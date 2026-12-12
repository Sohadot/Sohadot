#!/usr/bin/env node
// Content Security Policy for valuation.html.
//
// The page is served by GitHub Pages, which cannot send response headers, so
// the policy is delivered as a <meta http-equiv="Content-Security-Policy">
// element placed before any script. A meta policy cannot carry
// frame-ancestors, report-uri or sandbox; those need a response header.
//
// The policy is derived, not hand-written:
//   * scripts: the page's own files plus the SHA-256 hash of each inline
//     executable script (no 'unsafe-inline' for scripts, no third-party code);
//   * connect-src: the page itself plus only the services the visitor can ask
//     for explicitly — each registry RDAP server listed in the bundled IANA
//     bootstrap and RDAP supplement, Cloudflare DNS over HTTPS and the
//     Internet Archive availability API — and nothing else;
//   * styles: 'unsafe-inline' is kept for CSS only (the page and the engine's
//     rendered report use style attributes); it does not allow script.
//
//   node scripts/dive/valuation_csp.mjs --check   fail if valuation.html differs
//   node scripts/dive/valuation_csp.mjs --write   rewrite the policy in place
import { readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
export const PAGE = join(ROOT, 'valuation.html');
const START = '<!-- DIVE:CSP:START -->';
const END = '<!-- DIVE:CSP:END -->';
export const LOOKUP_ORIGINS = ['https://cloudflare-dns.com', 'https://archive.org'];

const origin = u => { const x = new URL(u); if (x.protocol !== 'https:') throw new Error(`non-HTTPS lookup endpoint: ${u}`); return x.origin; };

export function rdapOrigins() {
  const bootstrap = JSON.parse(readFileSync(join(ROOT, 'data/dive/rdap_bootstrap.json'), 'utf8'));
  const profiles = JSON.parse(readFileSync(join(ROOT, 'data/dive/tld_profiles.json'), 'utf8'));
  const urls = [...Object.values(bootstrap.servers || {}), ...Object.values(profiles.rdap_supplement?.servers || {})];
  return [...new Set(urls.map(origin))].sort();
}

// Inline executable scripts: <script> without src whose type is absent or a JavaScript type.
export function inlineScripts(html) {
  const out = [];
  const re = /<script(\s[^>]*)?>([\s\S]*?)<\/script>/gi;
  let m;
  while ((m = re.exec(html))) {
    const attrs = m[1] || '';
    if (/\ssrc\s*=/i.test(attrs)) continue;
    const type = (attrs.match(/\stype\s*=\s*["']?([^"'\s>]+)/i) || [])[1];
    if (type && !/^(module|text\/javascript|application\/javascript)$/i.test(type)) continue; // data blocks (ld+json) do not execute
    out.push(m[2]);
  }
  return out;
}

export function buildPolicy(html) {
  const config = JSON.parse(readFileSync(join(ROOT, 'data/dive/config.json'), 'utf8'));
  // The usage-probe Worker is not activated. Activating it must come with a reviewed
  // change to this policy, so a configured endpoint is never added implicitly.
  if (config.usage_probe_endpoint) throw new Error('usage_probe_endpoint is set: add it to the policy deliberately after review');
  const hashes = inlineScripts(html).map(s => `'sha256-${createHash('sha256').update(s, 'utf8').digest('base64')}'`);
  const directives = [
    ["default-src", "'none'"],
    ['script-src', ["'self'", ...hashes].join(' ')],
    ['style-src', "'self' 'unsafe-inline'"],
    ['img-src', "'self' data:"],
    ['font-src', "'self'"],
    ['connect-src', ["'self'", ...LOOKUP_ORIGINS, ...rdapOrigins()].join(' ')],
    ['manifest-src', "'self'"],
    ['frame-src', "'none'"],
    ['worker-src', "'none'"],
    ['object-src', "'none'"],
    ['base-uri', "'self'"],
    ['form-action', "'self'"],
  ];
  return directives.map(([k, v]) => (v ? `${k} ${v}` : k)).join('; ');
}

export function render(html) {
  const i = html.indexOf(START), j = html.indexOf(END);
  if (i < 0 || j < i) throw new Error('valuation.html has no DIVE:CSP markers');
  const meta = `${START}\n  <meta http-equiv="Content-Security-Policy" content="${buildPolicy(html)}"/>\n  ${END}`;
  return html.slice(0, i) + meta + html.slice(j + END.length);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const html = readFileSync(PAGE, 'utf8');
  const next = render(html);
  if (process.argv.includes('--write')) { writeFileSync(PAGE, next); console.log('valuation.html: Content Security Policy written'); }
  else if (next !== html) { console.error('valuation.html: Content Security Policy is out of date; run node scripts/dive/valuation_csp.mjs --write'); process.exit(1); }
  else console.log('valuation.html: Content Security Policy is current');
}
