import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { nodeFetchJson, createDataSource } from '../../js/dive/data.js';
import { createEngine } from '../../js/dive/engine.js';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
export const fetchJson = nodeFetchJson(ROOT, fs, path);
export const NOW = new Date('2026-12-09T00:00:00Z');
let enginePromise = null;
export const engine = () => (enginePromise ??= createEngine(fetchJson, { includeUnpublished: true }));
export const data = () => createDataSource(fetchJson, { includeUnpublished: true });
export const readJson = rel => JSON.parse(fs.readFileSync(path.join(ROOT, rel), 'utf8'));
export const noNetwork = async () => { throw new Error('network access is not allowed in this test'); };

export function mockResponse(status, body, headers = {}) {
  return { status, ok: status >= 200 && status < 300, headers: { get: k => headers[k.toLowerCase()] ?? null }, json: async () => body };
}
