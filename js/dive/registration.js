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
  // Several extensions often share one registry server (for example .io, .ai, .info and .me),
  // and some of those servers refuse bursts without CORS headers, which the browser reports
  // as a network error. Requests to one host are therefore spaced by minGapMs.
  // hostGapMs sets a different spacing for named hosts (a public DNS resolver built for high
  // request rates needs less spacing than a registry's RDAP server).
  constructor({ maxConcurrent = 3, minGapMs = 700, hostGapMs = {}, now = () => Date.now(), sleep = ms => new Promise(r => setTimeout(r, ms)) } = {}) {
    this.maxConcurrent = maxConcurrent; this.minGapMs = minGapMs; this.hostGapMs = hostGapMs; this.now = now; this.sleep = sleep;
    this.active = 0; this.queue = []; this.lastByHost = new Map(); this.blockedUntil = new Map();
  }
  isBlocked(host) { return (this.blockedUntil.get(host) || 0) > this.now(); }
  block(host, seconds) { this.blockedUntil.set(host, this.now() + Math.min(Math.max(seconds, 5), 300) * 1000); }
  async run(host, task) {
    if (this.active >= this.maxConcurrent) await new Promise(r => this.queue.push(r));
    this.active++;
    try {
      // The slot is reserved before waiting, so concurrent requests to one host queue behind
      // each other instead of all reading the same last-request time and leaving together.
      const last = this.lastByHost.get(host);
      const at = last === undefined ? this.now() : Math.max(this.now(), last + (this.hostGapMs[host] ?? this.minGapMs));
      this.lastByHost.set(host, at);
      const wait = at - this.now();
      if (wait > 0) await this.sleep(wait);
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

// Lifecycle stage of the current registration, read from RDAP status codes (RFC 8056
// mapping of EPP statuses) and the published expiry date. Each stage says what it means
// and what it does not.
const LIFECYCLE = [
  ['pending_delete', s => s.some(x => x.includes('pending delete')), 'The registry has scheduled the name for deletion.', 'Deletion is not certain until it happens, and the name may be restricted or re-registered immediately afterwards.'],
  ['redemption', s => s.some(x => x.includes('redemption period') || x.includes('pending restore')), 'The registration has been deleted by the registrar and can still be restored by the registrant.', 'The name is not available while it can be restored.'],
  ['on_hold', s => s.some(x => x.includes('server hold') || x.includes('client hold')), 'The name is on hold and does not resolve in DNS.', 'A hold has many causes (unpaid renewal, dispute, verification); the reason is not published.'],
  ['transfer_pending', s => s.some(x => x.includes('pending transfer')), 'A registrar transfer is in progress.', 'A registrar transfer is not necessarily a change of owner.'],
  ['grace', s => s.some(x => x.includes('auto renew period') || x.includes('renew period')), 'The registration is in a renewal grace period.', 'The registrant can usually still renew; the outcome is not known.'],
];

export function lifecycleOf(status, expires, now = new Date()) {
  for (const [stage, test, meaning, limit] of LIFECYCLE) if (test(status)) return { stage, meaning, limit, basis: 'RDAP status codes' };
  if (expires && new Date(expires) < now) return { stage: 'past_expiry', meaning: 'The published expiry date has passed, but the registry still holds a record, so the name has not dropped. What follows expiry depends on the registry: many keep the name through a renewal grace period and a redemption period before deleting it, and some country-code registries follow other rules.', limit: 'Registries often publish the expiry date late; the name may already be renewed.', basis: 'RDAP expiration event' };
  const days = expires ? Math.floor((new Date(expires) - now) / 864e5) : null;
  const locked = status.some(x => x.includes('transfer prohibited'));
  return {
    stage: 'active',
    meaning: `The registration is active${days !== null ? ` and expires in ${days} days` : ''}.${locked ? ' Transfers are locked, which is a common default protection.' : ''}`,
    limit: 'An active registration says nothing about how the name is used.',
    basis: expires ? 'RDAP status codes and expiration event' : 'RDAP status codes',
    expiresInDays: days,
  };
}

export function parseRdapDomain(json, { now = new Date(), parkingSuffixes = [] } = {}) {
  const created = eventDate(json.events, 'registration');
  const expires = eventDate(json.events, 'expiration');
  const changed = eventDate(json.events, 'last changed');
  const reregistered = eventDate(json.events, 'reregistration');
  const transferred = eventDate(json.events, 'transfer');
  const status = (json.status || []).map(s => String(s).toLowerCase()).slice(0, 20);
  const nameservers = (json.nameservers || []).map(n => String(n.ldhName || '').toLowerCase()).filter(Boolean).slice(0, 13);
  const parking = nameservers.map(ns => parkingSuffixes.find(p => ns === p || ns.endsWith('.' + p))).find(Boolean) || null;
  const ageYears = created ? (now - new Date(created)) / (365.25 * 864e5) : null;
  return {
    ldhName: json.ldhName ? String(json.ldhName).toLowerCase() : null,
    created, expires, changed, reregistered, transferred,
    currentRegistrationAgeYears: ageYears !== null && ageYears >= 0 ? Math.floor(ageYears * 10) / 10 : null,
    registrar: registrarOf(json.entities),
    status, flags: status.filter(s => CAUTION_STATUSES.some(c => s.includes(c))),
    nameservers, parkingIndicator: parking,
    dnssec: json.secureDNS?.delegationSigned ?? null,
    lifecycle: lifecycleOf(status, expires, now),
  };
}

// Whether the name is delegated in DNS (NS records at the registry), through Cloudflare's
// DNS-over-HTTPS JSON API. A delegation shows the name is registered; its absence does not
// show that it is available, because registered names can exist without DNS.
export async function dnsDelegation(asciiDomain, { fetchImpl = globalThis.fetch, limiter = null, timeoutMs = 6000 } = {}) {
  const doFetch = async () => {
    const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = ctrl ? setTimeout(() => ctrl.abort(), timeoutMs) : null;
    try {
      return await fetchImpl(`https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(asciiDomain)}&type=NS`, { headers: { accept: 'application/dns-json' }, credentials: 'omit', referrerPolicy: 'no-referrer', signal: ctrl?.signal });
    } finally { if (timer) clearTimeout(timer); }
  };
  try {
    const res = limiter ? await limiter.run('cloudflare-dns.com', doFetch) : await doFetch();
    if (!res.ok) return 'unknown';
    const j = await res.json();
    const name = asciiDomain.toLowerCase().replace(/\.$/, '');
    if (j.Status === 0 && (j.Answer || []).some(a => a.type === 2 && String(a.name).toLowerCase().replace(/\.$/, '') === name)) return 'delegated';
    if (j.Status === 3) return 'not_delegated';
    return 'unknown';
  } catch {
    return 'unknown';
  }
}

// When the registry cannot be asked (no public RDAP service, or the request fails), the DNS
// delegation still answers part of the question. The registry's own reason is kept.
async function withDnsFallback(result, asciiDomain, opts) {
  if (!['unsupported', 'error'].includes(result.state) || opts.dnsFallback === false) return result;
  const dns = await dnsDelegation(asciiDomain, opts);
  const registryNote = result.message;
  const source = { ...(result.source || {}), dns: 'DNS delegation via Cloudflare DNS over HTTPS' };
  if (dns === 'delegated') return { ...result, state: 'registered_dns', source, registryNote, message: 'The name is delegated in DNS, so it is registered. Its registration dates and registrar could not be read from the registry.' };
  if (dns === 'not_delegated') return { ...result, state: 'not_in_dns', source, registryNote, message: 'No DNS delegation was found. Registered names can exist without DNS, so this does not show that the name is available.' };
  return result;
}

export async function lookupRegistration(asciiDomain, data, opts = {}) {
  return withDnsFallback(await lookupRegistry(asciiDomain, data, opts), asciiDomain, opts);
}

async function lookupRegistry(asciiDomain, data, { fetchImpl = globalThis.fetch, limiter = null, timeoutMs = DEFAULT_TIMEOUT_MS, retryDelayMs = 1500, now = new Date(), sleep = ms => new Promise(r => setTimeout(r, ms)) } = {}) {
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
    try {
      res = limiter ? await limiter.run(host, doFetch) : await doFetch();
    } catch (err) {
      // A network error may be a rate-limit answer the browser could not read: one retry, later.
      if (err?.name === 'AbortError' || !retryDelayMs) throw err;
      await sleep(retryDelayMs);
      res = limiter ? await limiter.run(host, doFetch) : await doFetch();
    }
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
      reregistration: facts.reregistered ? `The registry records a re-registration on ${facts.reregistered.slice(0, 10)}: the name was registered before, deleted and registered again.` : null,
      transfer: facts.transferred ? `The registry records a registrar transfer on ${facts.transferred.slice(0, 10)}. A registrar transfer is not necessarily a change of owner.` : null,
      firstRegistration: 'Not established: the earliest documented registration requires historical sources that are not integrated.',
      continuity: 'Not verified: continuous registration since the creation date cannot be confirmed from RDAP alone.',
    },
  };
}

// Registration history: what the current registry record shows, set against the earliest
// documented evidence available here (the domain's own documented sales, already filtered
// by display permission). The current creation date is never presented as the first-ever
// registration; a documented sale before it is reported as evidence of an earlier one.
// Month-level bounds of a sale date. Either side may be open: a lower bound alone ("on or after"),
// an upper bound alone ("on or before"), or neither (undated). Nothing is compared with a missing side.
function saleBounds(s) {
  const norm = (d, end) => (d ? (d.length === 4 ? `${d}-${end ? '12' : '01'}` : d.slice(0, 7)) : null);
  if (s.date_bounds && (s.date_bounds.lo || s.date_bounds.hi)) return { lo: s.date_bounds.lo || null, hi: s.date_bounds.hi || null };
  if (s.sale_date) return { lo: norm(s.sale_date, false), hi: norm(s.sale_date, true) };
  return { lo: null, hi: null };
}

export function boundsText({ lo, hi }) {
  if (lo && hi) return lo === hi ? lo : `between ${lo} and ${hi}`;
  if (lo) return `on or after ${lo}`;
  if (hi) return `on or before ${hi}`;
  return 'date unknown';
}

// A sale counts as verified only when its record says so; otherwise it is a reported sale.
const saleKind = s => (s.evidence_status === 'VERIFIED' ? 'verified sale' : 'reported sale');

// Earliest web capture of the name in the Internet Archive (Wayback Machine availability API,
// free, answered from the visitor's browser). A capture shows the name was in use on that date;
// it is not evidence of the first registration, and its absence shows nothing.
export async function archiveEarliest(asciiDomain, { fetchImpl = globalThis.fetch, limiter = null, timeoutMs = 9000 } = {}) {
  const source = 'Internet Archive Wayback Machine';
  const doFetch = async () => {
    const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = ctrl ? setTimeout(() => ctrl.abort(), timeoutMs) : null;
    try {
      return await fetchImpl(`https://archive.org/wayback/available?url=${encodeURIComponent(asciiDomain)}&timestamp=19900101`, { credentials: 'omit', referrerPolicy: 'no-referrer', signal: ctrl?.signal });
    } finally { if (timer) clearTimeout(timer); }
  };
  try {
    const res = limiter ? await limiter.run('archive.org', doFetch) : await doFetch();
    if (!res.ok) return { state: 'unknown', source, message: `The archive answered HTTP ${res.status}.` };
    const j = await res.json();
    const snap = j?.archived_snapshots?.closest;
    const ts = String(snap?.timestamp || '');
    if (snap?.available && /^\d{8}/.test(ts)) {
      return { state: 'found', source, date: `${ts.slice(0, 4)}-${ts.slice(4, 6)}-${ts.slice(6, 8)}`, url: /^https?:\/\/web\.archive\.org\//.test(snap.url || '') ? String(snap.url).replace(/^http:/, 'https:') : null };
    }
    if (j?.error) return { state: 'unknown', source, message: 'The archive did not answer in time.' };
    return { state: 'none', source };
  } catch {
    return { state: 'unknown', source, message: 'The archive could not be reached.' };
  }
}

export function registrationHistory(registration, ownHistory = [], archive = null) {
  const created = registration?.state === 'registered' ? registration.created || null : null;
  const sales = (ownHistory || []).map(s => ({ s, b: saleBounds(s) }));
  const dated = sales.filter(x => x.b.lo || x.b.hi);
  // Earliest by its earliest known bound; an open-ended sale may in fact be earlier or later.
  const key = x => x.b.lo || x.b.hi;
  const first = dated.slice().sort((a, b) => key(a).localeCompare(key(b)) || String(a.s.tx_id).localeCompare(String(b.s.tx_id)))[0] || null;
  const out = {
    currentCreated: created,
    earliestDocumented: first ? { kind: saleKind(first.s), from: first.b.lo, to: first.b.hi, when: boundsText(first.b), domain: first.s.domain, tx_id: first.s.tx_id, source: first.s.source_reference?.title || first.s.marketplace || 'sale record' } : null,
    relation: 'unknown',
    // No source available here establishes the first-ever registration date.
    firstRegistration: { established: false },
    archive: archive && archive.state === 'found' ? { date: archive.date, url: archive.url, source: archive.source } : null,
    facts: [],
    interpretations: [],
    gaps: [],
  };
  if (created) out.facts.push({ fact: `Current registration created ${created.slice(0, 10)}`, source: 'RDAP' });
  if (registration?.reregistered) out.facts.push({ fact: `Re-registration recorded ${registration.reregistered.slice(0, 10)}`, source: 'RDAP' });
  if (first) {
    const e = out.earliestDocumented;
    out.facts.push({ fact: `Earliest dated ${e.kind} of this domain in the evidence: ${e.when}${e.kind === 'reported sale' ? ' (as reported by its source; not independently verified)' : ''}`, source: e.source });
  }
  if (first && created) {
    const c = created.slice(0, 7);
    const { lo, hi } = first.b;
    const claim = first.s.evidence_status === 'VERIFIED' ? 'A verified sale' : 'A reported sale';
    if (hi && hi < c) {
      out.relation = 'evidence_predates_current_registration';
      out.interpretations.push(`${claim} (${hi} at the latest) predates the current registration (${c}). If the sale record is accurate, the name was held before the current record began: the current record follows a later re-registration, or the registry reset its creation date. Whether it stayed registered in between is not established.`);
    } else if (lo && lo >= c) {
      out.relation = 'evidence_within_current_registration';
      out.interpretations.push('The dated sales fall within the current registration. Whether the name was registered before it is not established.');
    } else if (lo && hi) {
      out.relation = 'overlapping';
      out.interpretations.push('The date of the earliest dated sale overlaps the start of the current registration; their order cannot be determined.');
    } else {
      out.relation = 'undetermined';
      out.interpretations.push(`The earliest dated sale is known only as ${boundsText(first.b)}, so its order relative to the current registration (${c}) cannot be determined.`);
    }
  }
  if (archive?.state === 'found') {
    out.facts.push({ fact: `Earliest web capture of the name: ${archive.date}`, source: archive.source });
    const a = archive.date.slice(0, 7);
    if (created && a < created.slice(0, 7)) {
      if (out.relation === 'unknown' || out.relation === 'evidence_within_current_registration') out.relation = 'evidence_predates_current_registration';
      out.interpretations.push(`A web capture from ${archive.date} predates the current registration (${created.slice(0, 7)}): the name was in use before the current record began. Whether it stayed registered in between is not established.`);
    }
  }
  // Drop versus expiry. A name drops only when the registry deletes it; an expiry date, a grace
  // period, redemption or a pending deletion is not a drop, and while the registry still returns
  // a record the name has not dropped. A deletion is documented only by a registry re-registration
  // event. Dates alone never establish one: earlier use or a sale before the current creation date
  // makes a deletion possible, but a registry can also reset creation dates (some country-code
  // registries do on transfer or migration), so it is reported as possible, not as a drop.
  const stage = registration?.lifecycle?.stage;
  if (registration?.reregistered) {
    out.drop = { state: 'documented', basis: 'RDAP reregistration event' };
    out.interpretations.push(`The name dropped before ${registration.reregistered.slice(0, 10)}: the registry records that it was deleted and registered again on that date.`);
  } else if (out.relation === 'evidence_predates_current_registration') {
    out.drop = { state: 'possible', basis: 'earlier evidence predates the current registration record; no registry record of a deletion' };
    out.interpretations.push('Earlier evidence predates the current registration record. This is consistent with a deletion and new registration, but also with a registry that reset its creation date; no registry record of a deletion is available here, so a drop is possible, not established.');
  } else if (['past_expiry', 'grace', 'redemption', 'pending_delete'].includes(stage)) {
    out.drop = { state: 'not_dropped', basis: 'the registry still returns a record (RDAP status codes and expiration event)' };
    out.interpretations.push('The name is past its expiry date or in a deletion stage, but the registry still holds a record, so it has not dropped. It drops only when the registry deletes it; until then it may still be renewed or restored, on terms that differ by registry.');
  } else if (registration?.state === 'registered') {
    out.drop = { state: 'none_documented', basis: 'RDAP' };
    out.gaps.push('No deletion of this name is documented here; a registry record describes only the current registration, so an earlier drop cannot be ruled out.');
  } else {
    out.drop = { state: 'unknown', basis: null };
  }
  if (!created) {
    if (registration?.state === 'registered') out.gaps.push('The registry record does not publish a creation date.');
    else out.gaps.push(`The current registry record was not retrieved${registration?.state && registration.state !== 'not_requested' ? ` (${String(registration.state).replace(/_/g, ' ')})` : ''}.`);
  }
  out.gaps.push(archive?.state === 'found'
    ? 'A web capture shows when the name was in use, not when it was first registered: the first-ever registration date is not established.'
    : archive?.state === 'none'
      ? 'The web archive holds no capture of this name, which says nothing about its registration history; the first-ever registration date is not established.'
      : `The web archive ${archive ? 'did not answer' : 'was not consulted'} and no historical registration records are available, so the first-ever registration date is not established.`);
  if (!sales.length) out.gaps.push('No sale of this domain is available here.');
  else if (dated.length < sales.length) out.gaps.push('Some sales of this domain have no usable date and are not placed in time.');
  if (dated.some(x => !x.b.lo || !x.b.hi)) out.gaps.push('Some sale dates are known only as a lower or upper bound.');
  out.gaps.push('Continuous registration between dates cannot be verified from these sources.');
  return out;
}
