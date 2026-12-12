import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PAGE, render, buildPolicy, inlineScripts, rdapOrigins, LOOKUP_ORIGINS } from '../../scripts/dive/valuation_csp.mjs';

const html = readFileSync(PAGE, 'utf8');
const policy = Object.fromEntries(buildPolicy(html).split('; ').map(d => { const [k, ...v] = d.split(' '); return [k, v]; }));

test('valuation.html carries the current, derived Content Security Policy before any script', () => {
  assert.equal(render(html), html, 'run node scripts/dive/valuation_csp.mjs --write');
  const meta = html.indexOf('http-equiv="Content-Security-Policy"');
  assert.ok(meta > 0 && meta < html.indexOf('<script'), 'the policy must precede every script element');
});

test('the page loads no third-party code, frames or fonts', () => {
  for (const marker of ['googletagmanager', 'google-analytics', 'gtag(', 'adsbygoogle', 'googlesyndication', 'doubleclick', 'fonts.googleapis', 'fonts.gstatic']) {
    assert.ok(!html.toLowerCase().includes(marker), marker);
  }
  for (const m of html.matchAll(/<(script|link|iframe|img)\b[^>]*\s(src|href)\s*=\s*["']([^"']+)["']/gi)) {
    const [, tag, attr, url] = m;
    if (tag.toLowerCase() === 'link' && !/rel=["'](stylesheet|preconnect|preload|modulepreload|icon)["']/i.test(m[0])) continue; // canonical, alternate
    assert.ok(url.startsWith('/') || url.startsWith('data:'), `${tag} ${attr}=${url} is not served by the page itself`);
  }
  assert.ok(!/\son[a-z]+\s*=/i.test(html.replace(/<script[\s\S]*?<\/script>/gi, '')), 'no inline event-handler attributes');
});

test('scripts are limited to the page itself and hashed inline code; connections to reviewed lookup services', () => {
  assert.deepEqual(policy['default-src'], ["'none'"]);
  assert.equal(policy['script-src'][0], "'self'");
  assert.equal(policy['script-src'].length, 1 + inlineScripts(html).length);
  assert.ok(policy['script-src'].slice(1).every(s => /^'sha256-[A-Za-z0-9+/]+=*'$/.test(s)));
  for (const k of ['script-src', 'connect-src', 'img-src', 'font-src', 'default-src']) {
    assert.ok(!policy[k].some(s => s === '*' || s === 'https:' || s.includes('*') || s === "'unsafe-eval'"), `${k} has no wildcard or eval`);
  }
  assert.ok(!policy['script-src'].includes("'unsafe-inline'"));
  assert.deepEqual(policy['connect-src'], ["'self'", ...LOOKUP_ORIGINS, ...rdapOrigins()]);
  assert.ok(policy['connect-src'].slice(1).every(o => o.startsWith('https://')));
  for (const k of ['frame-src', 'object-src', 'worker-src']) assert.deepEqual(policy[k], ["'none'"], k);
});
