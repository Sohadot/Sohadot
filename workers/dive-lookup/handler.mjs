// DIVE usage probe — Cloudflare Worker handler (prepared, NOT activated).
//
// GET /api/dive/usage?domain=<registrable domain>
// Classifies how a domain is used: active · redirect · parked · for_sale ·
// inactive · no_address · unknown. It fetches only the domain's own home
// page, never a user-supplied URL.
//
// SSRF and abuse controls
//   * input must be a registrable ICANN domain (PSL), no subdomain, no port,
//     no path; IP literals and private suffixes are refused;
//   * the domain's A/AAAA records are resolved over DNS-over-HTTPS first and
//     any private, loopback, link-local, CGNAT, multicast or reserved address
//     is refused (Workers cannot reach private networks in any case, which
//     also closes the DNS-rebinding window);
//   * redirects are followed manually, at most 3, only within the same
//     registrable domain and only to http/https on default ports; a redirect
//     elsewhere is reported, not followed;
//   * per-request timeout, total time budget and a 64 KiB body cap;
//   * per-client rate limit (Cloudflare rate-limiting binding when bound,
//     otherwise a per-isolate token bucket) and a 6-hour result cache;
//   * no request logging of queried domains; responses are JSON only.

import { parseInput, registrableDomain } from '../../js/dive/identity.js';
import { compilePsl } from '../../js/dive/data.js';

export const LIMITS = { redirects: 3, timeoutMs: 6000, budgetMs: 12000, bodyBytes: 65536, cacheSeconds: 21600 };
const ALLOWED_ORIGINS = ['https://sohadot.com', 'https://www.sohadot.com'];

const PARKING_PATTERNS = [/sedoparking|parkingcrew|bodis\.com|above\.com\/|parklogic|domain (?:is )?parked|this domain (?:name )?(?:has been|is) registered|parked (?:free|courtesy)/i];
const SALE_PATTERNS = [/(?:this|the) domain (?:name )?(?:is|may be) for sale|buy this domain|make an offer|afternic\.com|dan\.com|sedo\.com\/search|atom\.com\/name|hugedomains\.com|squadhelp\.com|brandbucket\.com/i];

export function isUnsafeIp(ip) {
  if (/^\d+\.\d+\.\d+\.\d+$/.test(ip)) {
    const [a, b] = ip.split('.').map(Number);
    return a === 0 || a === 10 || a === 127 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) || (a === 192 && b === 0) || (a === 198 && (b === 18 || b === 19)) || a >= 224;
  }
  const v6 = ip.toLowerCase();
  if (!/^[0-9a-f:.]+$/.test(v6) || !v6.includes(':')) return true; // not an address we can reason about
  if (v6 === '::' || v6 === '::1') return true;
  // Unique-local, link-local, multicast, documentation, NAT64, discard-only, Teredo and ORCHID ranges.
  if (/^f[cd]/.test(v6) || /^fe[89ab]/.test(v6) || /^ff/.test(v6) || /^2001:0?db8:/.test(v6) || /^64:ff9b:/.test(v6) || /^100::/.test(v6) || /^2001:0{0,4}:/.test(v6) || /^2001:0?0?[12][0-9a-f]:/.test(v6)) return true;
  // IPv4-mapped or IPv4-compatible forms, dotted or hexadecimal: judge the embedded IPv4 address.
  const dotted = v6.match(/^::(?:ffff:)?(\d+\.\d+\.\d+\.\d+)$/);
  if (dotted) return isUnsafeIp(dotted[1]);
  const hex = v6.match(/^::(?:ffff:)?([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
  if (hex) return isUnsafeIp(hexToV4(hex[1], hex[2]));
  // 6to4 (2002::/16) carries an IPv4 address in its next 32 bits.
  const sixToFour = v6.match(/^2002:([0-9a-f]{1,4}):([0-9a-f]{1,4})(?::|$)/);
  if (sixToFour) return isUnsafeIp(hexToV4(sixToFour[1], sixToFour[2]));
  return false;
}

function hexToV4(hi, lo) {
  const a = parseInt(hi, 16), b = parseInt(lo, 16);
  return `${a >> 8}.${a & 255}.${b >> 8}.${b & 255}`;
}

export function validateTarget(raw, psl) {
  if (typeof raw !== 'string' || raw.length > 253 || /[/:?#@\s]/.test(raw)) return { ok: false, code: 'invalid_domain' };
  const p = parseInput(raw);
  if (!p.ok) return { ok: false, code: 'invalid_domain' };
  const r = registrableDomain(p.ascii, psl);
  if (r.suffixType !== 'icann' || r.registrable !== p.ascii) return { ok: false, code: 'not_registrable_domain' };
  return { ok: true, domain: p.ascii };
}

function sameSite(host, domain) {
  return host === domain || host === `www.${domain}`;
}

export function classifyBody(status, html) {
  if (status >= 400) return { state: 'inactive', detail: `The home page answered HTTP ${status}.` };
  if (SALE_PATTERNS.some(re => re.test(html))) return { state: 'for_sale', detail: 'The page contains for-sale or marketplace wording.' };
  if (PARKING_PATTERNS.some(re => re.test(html))) return { state: 'parked', detail: 'The page matches a parking-service pattern.' };
  const text = html.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>|<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
  if (text.length < 40) return { state: 'inactive', detail: 'The page has almost no content.' };
  return { state: 'active', detail: 'The home page serves content.' };
}

async function readCapped(res, cap) {
  const reader = res.body?.getReader?.();
  if (!reader) return (await res.text()).slice(0, cap);
  const chunks = []; let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    chunks.push(value);
    if (total >= cap) { await reader.cancel(); break; }
  }
  const buf = new Uint8Array(Math.min(total, cap)); let off = 0;
  for (const c of chunks) { const n = Math.min(c.byteLength, cap - off); buf.set(c.subarray(0, n), off); off += n; if (off >= cap) break; }
  return new TextDecoder('utf-8', { fatal: false }).decode(buf);
}

async function resolveAll(domain, fetchImpl) {
  const ips = [];
  for (const type of ['A', 'AAAA']) {
    const res = await fetchImpl(`https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(domain)}&type=${type}`, { headers: { accept: 'application/dns-json' }, signal: AbortSignal.timeout(LIMITS.timeoutMs) });
    if (!res.ok) throw new Error('dns');
    const j = await res.json();
    for (const a of j.Answer || []) if (a.type === 1 || a.type === 28) ips.push(a.data);
  }
  return ips;
}

export async function probe(domain, { fetchImpl, now = () => Date.now() }) {
  const started = now();
  const ips = await resolveAll(domain, fetchImpl).catch(() => null);
  if (ips === null) return { state: 'unknown', detail: 'DNS lookup failed.' };
  if (!ips.length) return { state: 'no_address', detail: 'No address records. This says nothing about availability.' };
  if (ips.some(isUnsafeIp)) return { state: 'unknown', detail: 'The domain resolves to a non-public address; it was not contacted.' };
  let url = `https://${domain}/`;
  for (let hop = 0; hop <= LIMITS.redirects; hop++) {
    if (now() - started > LIMITS.budgetMs) return { state: 'unknown', detail: 'Time budget exceeded.' };
    let res;
    try {
      res = await fetchImpl(url, { redirect: 'manual', headers: { 'user-agent': 'SOHADOT-DIVE-usage-probe/1.0 (+https://sohadot.com/valuation.html)', accept: 'text/html' }, signal: AbortSignal.timeout(LIMITS.timeoutMs) });
    } catch {
      if (hop === 0 && url.startsWith('https://')) { url = `http://${domain}/`; continue; }
      return { state: 'inactive', detail: 'The web server did not respond.' };
    }
    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers.get('location');
      let next;
      try { next = new URL(loc, url); } catch { return { state: 'unknown', detail: 'Invalid redirect.' }; }
      if (!['http:', 'https:'].includes(next.protocol) || (next.port && !['80', '443'].includes(next.port)) || next.username || next.password) {
        return { state: 'redirect', detail: 'Redirects to a non-web or non-default-port address (not followed).' };
      }
      if (!sameSite(next.hostname, domain)) return { state: 'redirect', detail: 'Redirects to another site.', redirectTo: next.hostname };
      // A new host name (for example www.) is checked like the original before it is contacted.
      if (next.hostname !== new URL(url).hostname) {
        const hopIps = await resolveAll(next.hostname, fetchImpl).catch(() => null);
        if (!hopIps || !hopIps.length || hopIps.some(isUnsafeIp)) return { state: 'redirect', detail: 'Redirects within the site to a host that could not be verified as public (not followed).' };
      }
      url = next.toString();
      continue;
    }
    const html = await readCapped(res, LIMITS.bodyBytes).catch(() => '');
    return classifyBody(res.status, html);
  }
  return { state: 'unknown', detail: 'Too many redirects.' };
}

export class TokenBucket {
  constructor({ capacity = 20, refillPerMinute = 20, now = () => Date.now() } = {}) { this.c = capacity; this.r = refillPerMinute; this.now = now; this.b = new Map(); }
  take(key) {
    const t = this.now(); const s = this.b.get(key) || { tokens: this.c, at: t };
    s.tokens = Math.min(this.c, s.tokens + ((t - s.at) / 60000) * this.r); s.at = t;
    if (this.b.size > 5000) this.b.clear();
    if (s.tokens < 1) { this.b.set(key, s); return false; }
    s.tokens -= 1; this.b.set(key, s); return true;
  }
}

export function createHandler({ pslRaw, fetchImpl = (...a) => fetch(...a), cache = null, bucket = new TokenBucket(), now = () => Date.now() }) {
  const psl = compilePsl(pslRaw);
  const json = (status, body, origin, extra = {}) => new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'x-content-type-options': 'nosniff', 'cache-control': status === 200 ? `public, max-age=${LIMITS.cacheSeconds}` : 'no-store', ...(ALLOWED_ORIGINS.includes(origin) ? { 'access-control-allow-origin': origin, vary: 'Origin' } : {}), ...extra },
  });
  return async function handle(request, env = {}) {
    const url = new URL(request.url);
    const origin = request.headers.get('origin') || '';
    if (url.pathname !== '/api/dive/usage') return json(404, { error: 'not_found' }, origin);
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: ALLOWED_ORIGINS.includes(origin) ? { 'access-control-allow-origin': origin, 'access-control-allow-methods': 'GET', 'access-control-max-age': '86400' } : {} });
    if (request.method !== 'GET') return json(405, { error: 'method_not_allowed' }, origin);
    if ([...url.searchParams.keys()].some(k => k !== 'domain')) return json(400, { error: 'unexpected_parameters' }, origin);
    const target = validateTarget(url.searchParams.get('domain') || '', psl);
    if (!target.ok) return json(400, { error: target.code }, origin);
    const client = request.headers.get('cf-connecting-ip') || 'unknown';
    const allowed = env.RATE_LIMITER ? (await env.RATE_LIMITER.limit({ key: client })).success : bucket.take(client);
    if (!allowed) return json(429, { error: 'rate_limited' }, origin, { 'retry-after': '60' });
    const cacheKey = new Request(`https://dive-usage.cache/${target.domain}`);
    const hit = cache ? await cache.match(cacheKey) : null;
    if (hit) {
      const body = await hit.json();
      return json(200, { ...body, cached: true }, origin);
    }
    let result;
    try { result = await probe(target.domain, { fetchImpl, now }); } catch { result = { state: 'unknown', detail: 'The check could not be completed.' }; }
    const body = { domain: target.domain, ...result, observedAt: new Date(now()).toISOString(), method: 'DIVE usage probe v1' };
    // Only completed observations are cached; an "unknown" result is retried on the next request.
    if (cache && result.state !== 'unknown') await cache.put(cacheKey, new Response(JSON.stringify(body), { headers: { 'cache-control': `max-age=${LIMITS.cacheSeconds}` } }));
    return json(200, body, origin);
  };
}
