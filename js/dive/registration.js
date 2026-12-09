// DIVE module 5 — Registration History Intelligence (RDAP, RFC 9083).
//
// Input:  a registrable ASCII domain, the data source, an injectable fetch.
// Output: an explicit lookup state and, when a record exists, registry facts:
//         creation date of the current registration, last change, expiry,
//         registrar, registry operator (RDAP server), status codes and
//         nameservers. Registrant contact data is never read or stored.
// States: registered · no_record · reserved · unsupported · rate_limited ·
//         error · not_requested. "no_record" means the registry returned no
//         record; it is NEVER reported as "available".
// Limits: RDAP describes the current registration only. It cannot show the
//         first-ever registration, earlier owners or continuity.

const DEFAULT_TIMEOUT_MS = 8000;

export class RequestLimiter {
  // Caps concurrent requests, spaces requests to one host and backs off a
  // host that answered 429. Session-scoped; nothing is persisted.
  constructor({ maxConcurrent = 3, minGapMs = 350, now = () => Date.now(), sleep = ms => new Promise(r => setTimeout(r, ms)) } = {}) {
    this.maxConcurrent = maxConcurrent; this.minGapMs = minGapMs; this.now = now; this.sleep = sleep;
    this.active = 0; this.queue = []; this.lastByHost = new Map(); this.blockedUntil = new Map();
  }
  isBlocked(host) { return (this.blockedUntil.get(host) || 0) > this.now(); }
  block(host, seconds) { this.blockedUntil.set(host, this.now() + Math.min(Math.max(seconds, 5), 300) * 1000); }
  async run(host, task) {
    if (this.active >= this.maxConcurrent) await new Promise(r => this.queue.push(r));
    this.active++;
    try {
      const wait = (this.lastByHost.get(host) || 0) + this.minGapMs - this.now();
      if (wait > 0) await this.sleep(wait);
      this.lastByHost.set(host, this.now());
      return await task();
    } finally {
      this.active--;
      const next = this.queue.shift();
      if (next) next();
    }
  }
}

export async function rdapServerFor(asciiDomain, data) {
  const tld = asciiDomain.split('.').pop();
  const [bootstrap, profiles] = await Promise.all([data.rdap(), data.tld()]);
  if (bootstrap.servers[tld]) return { url: bootstrap.servers[tld], basis: `IANA RDAP bootstrap (${bootstrap.publication?.slice(0, 10)})` };
  const sup = profiles.rdap_supplement?.servers?.[tld];
  if (sup) return { url: sup, basis: 'DIVE supplementary RDAP list' };
  return null;
}

function eventDate(events, action) {
  const e = (events || []).find(x => x.eventAction === action);
  return e?.eventDate || null;
}

function registrarOf(entities) {
  for (const ent of entities || []) {
    if (!(ent.roles || []).includes('registrar')) continue; // registrant/admin entities are skipped by design
    const fn = (ent.vcardArray?.[1] || []).find(v => v[0] === 'fn');
    const ianaId = (ent.publicIds || []).find(p => /iana/i.test(p.type))?.identifier || null;
    return { name: fn ? String(fn[3]).slice(0, 120) : (ent.handle ? String(ent.handle).slice(0, 60) : null), ianaId };
  }
  return null;
}

const CAUTION_STATUSES = ['pending delete', 'redemption period', 'server hold', 'client hold', 'inactive', 'pending transfer', 'pending restore', 'auto renew period'];

export function parseRdapDomain(json, { now = new Date(), parkingSuffixes = [] } = {}) {
  const created = eventDate(json.events, 'registration');
  const expires = eventDate(json.events, 'expiration');
  const changed = eventDate(json.events, 'last changed');
  const status = (json.status || []).map(s => String(s).toLowerCase()).slice(0, 20);
  const nameservers = (json.nameservers || []).map(n => String(n.ldhName || '').toLowerCase()).filter(Boolean).slice(0, 13);
  const parking = nameservers.map(ns => parkingSuffixes.find(p => ns === p || ns.endsWith('.' + p))).find(Boolean) || null;
  const ageYears = created ? (now - new Date(created)) / (365.25 * 864e5) : null;
  return {
    ldhName: json.ldhName ? String(json.ldhName).toLowerCase() : null,
    created, expires, changed,
    currentRegistrationAgeYears: ageYears !== null && ageYears >= 0 ? Math.floor(ageYears * 10) / 10 : null,
    registrar: registrarOf(json.entities),
    status, flags: status.filter(s => CAUTION_STATUSES.some(c => s.includes(c))),
    nameservers, parkingIndicator: parking,
    dnssec: json.secureDNS?.delegationSigned ?? null,
  };
}

export async function lookupRegistration(asciiDomain, data, { fetchImpl = globalThis.fetch, limiter = null, timeoutMs = DEFAULT_TIMEOUT_MS, now = new Date() } = {}) {
  const base = { domain: asciiDomain, retrievedAt: now.toISOString(), source: null };
  const tld = await data.tld();
  const label = asciiDomain.split('.')[0];
  if (tld.reserved.tlds.includes(asciiDomain.split('.').pop()) || tld.reserved.second_level_labels.includes(label)) {
    return { ...base, state: 'reserved', message: 'Reserved by Internet standards; never registrable.' };
  }
  const server = await rdapServerFor(asciiDomain, data);
  if (!server) return { ...base, state: 'unsupported', message: `No public RDAP service is known for .${asciiDomain.split('.').pop()}; registration facts cannot be retrieved automatically.` };
  const url = `${server.url}domain/${encodeURIComponent(asciiDomain)}`;
  const host = new URL(server.url).host;
  const out = { ...base, source: { registryHost: host, basis: server.basis } };
  if (limiter?.isBlocked(host)) return { ...out, state: 'rate_limited', message: `${host} asked for fewer requests; try again in a few minutes.` };
  const lex = await data.lexicon();
  const doFetch = async () => {
    const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = ctrl ? setTimeout(() => ctrl.abort(), timeoutMs) : null;
    try {
      return await fetchImpl(url, { headers: { accept: 'application/rdap+json, application/json' }, credentials: 'omit', referrerPolicy: 'no-referrer', signal: ctrl?.signal });
    } finally { if (timer) clearTimeout(timer); }
  };
  let res;
  try {
    res = limiter ? await limiter.run(host, doFetch) : await doFetch();
  } catch (err) {
    // Browsers hide 429 responses that lack CORS headers behind a network
    // error, so a failure here may also be a rate limit.
    return { ...out, state: 'error', message: err?.name === 'AbortError' ? `${host} did not answer within ${timeoutMs / 1000} s.` : `Could not reach ${host} (network error, blocked request or unannounced rate limit).` };
  }
  if (res.status === 429) {
    const retry = Number(res.headers?.get?.('retry-after')) || 60;
    limiter?.block(host, retry);
    return { ...out, state: 'rate_limited', message: `${host} limited the number of requests.` };
  }
  if (res.status === 404) return { ...out, state: 'no_record', message: 'The registry returned no registration record. This does not prove the name is available: it may be reserved, blocked, premium or restricted by registry policy.' };
  if (!res.ok) return { ...out, state: 'error', message: `${host} answered with HTTP ${res.status}.` };
  let json;
  try { json = await res.json(); } catch { return { ...out, state: 'error', message: 'The registry response was not valid RDAP JSON.' }; }
  if (json?.objectClassName !== 'domain') return { ...out, state: 'error', message: 'The registry response did not describe a domain.' };
  const facts = parseRdapDomain(json, { now, parkingSuffixes: lex.parkingNs });
  return {
    ...out, state: 'registered', ...facts,
    interpretation: {
      age: facts.created ? `The current registration began on ${facts.created.slice(0, 10)}. Earlier registrations, if any, are not visible in RDAP.` : 'The registry did not publish a creation date.',
      firstRegistration: 'Not established: the earliest documented registration requires historical sources that are not integrated.',
      continuity: 'Not verified: continuous registration since the creation date cannot be confirmed from RDAP alone.',
    },
  };
}
