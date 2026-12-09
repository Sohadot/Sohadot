import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createHandler, isUnsafeIp, validateTarget, classifyBody, TokenBucket } from './handler.mjs';
import { compilePsl } from '../../js/dive/data.js';

const pslRaw = JSON.parse(fs.readFileSync(new URL('../../data/dive/psl.json', import.meta.url)));
const psl = compilePsl(pslRaw);
const dns = (ips) => ({ ok: true, json: async () => ({ Status: 0, Answer: ips.map(ip => ({ type: ip.includes(':') ? 28 : 1, data: ip })) }) });
const page = (status, html = '', headers = {}) => new Response(html, { status, headers });
const req = (q, init = {}) => new Request(`https://sohadot.com/api/dive/usage${q}`, { headers: { origin: 'https://sohadot.com', 'cf-connecting-ip': '203.0.113.9' }, ...init });

function fakeFetch(routes) {
  const calls = [];
  const f = async (url, opts) => {
    calls.push(url);
    for (const [re, resp] of routes) if (re.test(url)) return typeof resp === 'function' ? resp(url, opts) : resp;
    throw new Error(`unexpected fetch ${url}`);
  };
  f.calls = calls;
  return f;
}

test('private, loopback, link-local, CGNAT and mapped addresses are unsafe', () => {
  for (const ip of ['10.0.0.1', '127.0.0.1', '169.254.169.254', '172.20.1.1', '192.168.1.1', '100.64.0.1', '0.0.0.0', '224.0.0.1', '::1', 'fd00::1', 'fe80::1', '::ffff:10.0.0.1']) assert.equal(isUnsafeIp(ip), true, ip);
  for (const ip of ['93.184.216.34', '2606:4700::1111']) assert.equal(isUnsafeIp(ip), false, ip);
});

test('only registrable ICANN domains are accepted as targets', () => {
  assert.equal(validateTarget('example.com', psl).ok, true);
  for (const bad of ['http://example.com', 'example.com:8080', 'www.example.com', 'foo.github.io', '127.0.0.1', 'localhost', 'a@b.com', 'example.com/x', '']) assert.equal(validateTarget(bad, psl).ok, false, bad);
});

test('a domain resolving to a private address is never contacted', async () => {
  const f = fakeFetch([[/dns-query.*type=A$/, dns(['10.1.2.3'])], [/dns-query.*AAAA/, dns([])]]);
  const h = createHandler({ pslRaw, fetchImpl: f });
  const body = await (await h(req('?domain=rebind-test.com'))).json();
  assert.equal(body.state, 'unknown');
  assert.ok(!f.calls.some(u => u.startsWith('https://rebind-test.com')));
});

test('redirects: same-site followed, cross-site reported, odd ports refused', async () => {
  let f = fakeFetch([[/dns-query/, dns(['93.184.216.34'])], [/^https:\/\/acme\.com\/$/, page(301, '', { location: 'https://www.acme.com/' })], [/^https:\/\/www\.acme\.com\/$/, page(200, '<html><body>' + 'Welcome to Acme tools and services. '.repeat(5) + '</body></html>')]]);
  assert.equal((await (await createHandler({ pslRaw, fetchImpl: f })(req('?domain=acme.com'))).json()).state, 'active');
  f = fakeFetch([[/dns-query/, dns(['93.184.216.34'])], [/^https:\/\/acme\.com\/$/, page(302, '', { location: 'https://other.example/' })]]);
  const r = await (await createHandler({ pslRaw, fetchImpl: f })(req('?domain=acme.com'))).json();
  assert.equal(r.state, 'redirect');
  assert.ok(!f.calls.some(u => u.startsWith('https://other.example')));
  f = fakeFetch([[/dns-query/, dns(['93.184.216.34'])], [/^https:\/\/acme\.com\/$/, page(302, '', { location: 'http://acme.com:8443/' })]]);
  assert.equal((await (await createHandler({ pslRaw, fetchImpl: f })(req('?domain=acme.com'))).json()).state, 'redirect');
});

test('page classification: parked, for sale, inactive, active', () => {
  assert.equal(classifyBody(200, 'This domain is for sale! Make an offer').state, 'for_sale');
  assert.equal(classifyBody(200, '<script src="//sedoparking.com/x"></script>').state, 'parked');
  assert.equal(classifyBody(503, '').state, 'inactive');
  assert.equal(classifyBody(200, '<p>' + 'Real content about our products. '.repeat(4) + '</p>').state, 'active');
});

test('method, parameters, CORS and rate limiting', async () => {
  const h = createHandler({ pslRaw, fetchImpl: fakeFetch([[/dns-query/, dns([])]]), bucket: new TokenBucket({ capacity: 2, refillPerMinute: 0 }) });
  assert.equal((await h(req('?domain=acme.com', { method: 'POST' }))).status, 405);
  assert.equal((await h(req('?domain=acme.com&url=http://x'))).status, 400);
  const ok = await h(req('?domain=acme.com'));
  assert.equal(ok.headers.get('access-control-allow-origin'), 'https://sohadot.com');
  await h(req('?domain=acme.com'));
  assert.equal((await h(req('?domain=acme.com'))).status, 429);
  const foreign = await createHandler({ pslRaw, fetchImpl: fakeFetch([[/dns-query/, dns([])]]) })(new Request('https://sohadot.com/api/dive/usage?domain=acme.com', { headers: { origin: 'https://evil.example' } }));
  assert.equal(foreign.headers.get('access-control-allow-origin'), null);
});

test('the response body is capped', async () => {
  const big = 'x'.repeat(500000) + 'This domain is for sale';
  const f = fakeFetch([[/dns-query/, dns(['93.184.216.34'])], [/^https:\/\/acme\.com\/$/, page(200, big)]]);
  const r = await (await createHandler({ pslRaw, fetchImpl: f })(req('?domain=acme.com'))).json();
  assert.notEqual(r.state, 'for_sale', 'text beyond the cap is not read');
});
