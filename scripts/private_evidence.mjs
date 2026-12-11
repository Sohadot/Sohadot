// Location of sales evidence that is not published in this repository.
// See scripts/private_evidence.py: checks that need the records read a copy
// from SOHADOT_PRIVATE_EVIDENCE_DIR (outside the repository, same relative
// paths). Without it they report that they were not run.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const ENV = 'SOHADOT_PRIVATE_EVIDENCE_DIR';
export const PRIVATE_FILES = new Set([
  'data/valuation_comps_seed.json',
  'data/valuation_comps.json',
  'data/dive/evidence/approved-comps.v1.json',
  'research/valuation-evidence/registry/transactions.v1.json',
  'research/valuation-evidence/investigations/seed-45.v1.json',
  'research/valuation-evidence/sprint-1b/engine-bias-baseline.v1.json',
  // Relevance labels name the domains in the private package, so they are private too.
  'tests/fixtures/dive/relevance-labels.v0.json',
  'tests/fixtures/dive/relevance-labels.v0.second-reviewer.json',
  'research/valuation-evidence/indicative-validation/approved.v1.json',
  'research/valuation-evidence/indicative-validation/report.private.json',
]);

export function privateBase() {
  const v = process.env[ENV];
  if (!v) return null;
  const root = path.resolve(v);
  if (root === REPO_ROOT || root.startsWith(REPO_ROOT + path.sep)) throw new Error(`${ENV} must point outside the repository`);
  return root;
}

export function privateAvailable(...rels) {
  const root = privateBase();
  return !!root && rels.every(r => fs.existsSync(path.join(root, r)));
}

// Resolve a repository-relative path: private files come from the private directory only.
export function resolveData(rel) {
  if (PRIVATE_FILES.has(rel)) {
    const root = privateBase();
    if (!root) { const e = new Error(`NOT RUN: ${rel} is private sales evidence (${ENV} not set)`); e.code = 'PRIVATE_EVIDENCE_UNAVAILABLE'; throw e; }
    return path.join(root, rel);
  }
  return path.join(REPO_ROOT, rel);
}

// Node fetchJson for DIVE data: private evidence files come from the private directory.
export function privateAwareFetchJson(fs) {
  return async rel => JSON.parse(await fs.promises.readFile(resolveData(rel), 'utf8'));
}
