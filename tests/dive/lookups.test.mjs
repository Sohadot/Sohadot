import test from 'node:test';
import assert from 'node:assert/strict';
import { data, engine, mockResponse, NOW } from './helpers.mjs';
import { lookupRegistration, RequestLimiter, parseRdapDomain } from '../../js/dive/registration.js';
import { analyzeCrossTld, adoptionSummary, extensionSet, extensionPlan } from '../../js/dive/crosstld.js';

const rdapBody = {
  objectClassName: 'domain', ldhName: 'PAINT.COM', status: ['client transfer prohibited', 'pending delete'],
  events: [{ eventAction: 'registration', eventDate: '1996-04-05T04:00:00Z' }, { eventAction: 'expiration', eventDate: '2027-04-06T04:00:00Z' }, { eventAction: 'last changed', eventDate: '2025-01-01T00:00:00Z' }],
  entities: [
    { roles: ['registrar'], vcardArray: ['vcard', [['fn', {}, 'text', 'Example Registrar, Inc.']]], publicIds: [{ type: 'IANA Registrar ID', identifier: '9999' }] },
    { roles: ['registrant'], vcardArray: ['vcard', [['fn', {}, 'text', 'PRIVATE PERSON'], ['email', {}, 'text', 'private@example.org']]] },
  ],
  nameservers: [{ ldhName: 'NS1.SEDOPARKING.COM' }, { ldhName: 'NS2.SEDOPARKING.COM' }],
};

test('RDAP: registry facts parsed, registrant data never read', async () => {
  const urls = [];
  const r = await lookupRegistration('paint.com', data(), { fetchImpl: async u => { urls.push(u); return mockResponse(200, rdapBody); }, now: NOW });
  assert.equal(urls[0], 'https://rdap.verisign.com/com/v1/domain/paint.com');
  assert.equal(r.state, 'registered');
  assert.equal(r.created, '1996-04-05T04:00:00Z');
  assert.equal(r.registrar.name, 'Example Registrar, Inc.');
  assert.ok(r.flags.includes('pending delete'));
  assert.equal(r.parkingIndicator, 'sedoparking.com');
  assert.doesNotMatch(JSON.stringify(r), /PRIVATE PERSON|private@example/);
  assert.match(r.interpretation.firstRegistration, /Not established/);
});

test('RDAP: 404 is "no record", never "available"; 429, errors, unsupported and reserved are explicit', async () => {
  const no = await lookupRegistration('zzqxv.com', data(), { fetchImpl: async () => mockResponse(404, {}), now: NOW });
  assert.equal(no.state, 'no_record');
  assert.match(no.message, /does not prove the name is available/);
  assert.doesNotMatch(JSON.stringify(no), /"available"/);
  const limiter = new RequestLimiter({ minGapMs: 0 });
  const rl = await lookupRegistration('paint.com', data(), { fetchImpl: async () => mockResponse(429, {}, { 'retry-after': '30' }), limiter, now: NOW });
  assert.equal(rl.state, 'rate_limited');
  assert.equal((await lookupRegistration('paint.com', data(), { fetchImpl: async () => mockResponse(200, rdapBody), limiter, now: NOW })).state, 'rate_limited', 'blocked host is not hit again');
  assert.equal((await lookupRegistration('paint.com', data(), { fetchImpl: async () => { throw new TypeError('Failed to fetch'); }, now: NOW })).state, 'error');
  assert.equal((await lookupRegistration('paint.de', data(), { fetchImpl: async () => mockResponse(200, rdapBody), now: NOW })).state, 'unsupported');
  assert.equal((await lookupRegistration('example.com', data(), { fetchImpl: async () => mockResponse(200, rdapBody), now: NOW })).state, 'reserved');
});

test('request limiter caps concurrency', async () => {
  const limiter = new RequestLimiter({ maxConcurrent: 2, minGapMs: 0 });
  let active = 0, peak = 0;
  await Promise.all(Array.from({ length: 6 }, (_, i) => limiter.run(`h${i}`, async () => { active++; peak = Math.max(peak, active); await new Promise(r => setTimeout(r, 5)); active--; })));
  assert.equal(peak, 2);
});

test('cross-TLD: states and usage are observational; DNS absence is not availability', async () => {
  const e = await engine();
  const report = await e.analyze('paint.com', { now: NOW });
  const fetchImpl = async url => {
    if (url.includes('cloudflare-dns.com')) return mockResponse(200, url.includes('paint.net') ? { Status: 0, Answer: [{ type: 1, data: '192.0.2.1' }] } : { Status: 3 });
    if (url.includes('/domain/paint.net')) return mockResponse(200, { ...rdapBody, nameservers: [{ ldhName: 'ns1.example.net' }] });
    if (url.includes('/domain/paint.org')) return mockResponse(200, rdapBody);
    if (url.includes('/domain/paint.io')) return mockResponse(429, {});
    return mockResponse(404, {});
  };
  const ct = await analyzeCrossTld(report.identity, report.semantic, e.data, { fetchImpl, extensions: ['net', 'org', 'io', 'xyz', 'de', 'app', 'info'], now: NOW });
  const by = Object.fromEntries(ct.results.map(r => [r.extension, r]));
  assert.equal(by.net.usage.state, 'resolves');
  assert.equal(by.org.usage.state, 'parked');
  assert.equal(by.io.registration.state, 'rate_limited');
  assert.equal(by.xyz.registration.state, 'no_record');
  // .de has no public RDAP service; DNS shows no delegation, which is reported without implying availability.
  assert.equal(by.de.registration.state, 'not_in_dns');
  assert.match(by.de.registration.message, /does not show that the name is available/);
  assert.equal(ct.usageProbe, 'not_activated');
  assert.match(ct.summary.caution, /no price effect/);
  assert.equal(adoptionSummary([]).registrationLevel, 'not_determined');
});

test('cross-TLD extension set is configurable and skips non-registrable combinations', async () => {
  const e = await engine();
  const report = await e.analyze('lawyers.com', { now: NOW });
  const def = await extensionSet(report.identity, report.semantic, e.data);
  assert.ok(def.includes('net') && def.includes('legal'), 'industry extension added');
  assert.ok(!def.includes('com'));
  assert.deepEqual(await extensionSet(report.identity, report.semantic, e.data, ['.ORG', 'uk', 'org']), ['org', 'uk']);
});

test('engine.lookups re-assembles dependent modules', async () => {
  const e = await engine();
  const base = await e.analyze('paint.com', { now: NOW });
  const after = await e.lookups(base, { fetchImpl: async () => mockResponse(200, rdapBody), crossTld: false, now: NOW });
  assert.equal(after.registration.state, 'registered');
  assert.equal(after.development.stage, 'parked');
  assert.ok(after.risk.items.some(i => i.category === 'registration' && /pending delete/.test(i.finding)));
  assert.equal(after.confidence.find(c => c.component === 'Registration evidence').level, 'high');
});

test('parseRdapDomain tolerates missing fields', () => {
  const p = parseRdapDomain({ objectClassName: 'domain' });
  assert.equal(p.created, null);
  assert.equal(p.registrar, null);
});

test('optional files are not requested when known to be absent', async () => {
  const { createDataSource } = await import('../../js/dive/data.js');
  const requested = [];
  const fake = async p => {
    requested.push(p);
    if (p.endsWith('config.json')) return { aggregates_published: false };
    if (p.endsWith('wordnet/index.json')) return { shards: ['pa'] };
    if (p.endsWith('wordnet/pa.json')) return { paint: {} };
    throw new Error('404');
  };
  const src = createDataSource(fake);
  assert.equal(await src.aggregates(), null);
  assert.deepEqual(await src.wordnetShard('xq'), {});
  assert.ok((await src.wordnetShard('pa')).paint);
  assert.ok(!requested.some(p => /aggregate-stats|wordnet\/xq/.test(p)), requested.join(', '));
});

test('registration lifecycle, re-registration and transfer events are read without overstating them', async () => {
  const { parseRdapDomain, lifecycleOf } = await import('../../js/dive/registration.js');
  const now = new Date('2026-12-09T00:00:00Z');
  assert.equal(lifecycleOf(['pending delete'], null, now).stage, 'pending_delete');
  assert.equal(lifecycleOf(['redemption period'], null, now).stage, 'redemption');
  assert.equal(lifecycleOf(['client hold'], '2027-01-01T00:00:00Z', now).stage, 'on_hold');
  assert.equal(lifecycleOf(['auto renew period'], null, now).stage, 'grace');
  assert.equal(lifecycleOf(['active'], '2026-01-01T00:00:00Z', now).stage, 'past_expiry');
  const act = lifecycleOf(['client transfer prohibited'], '2027-12-09T00:00:00Z', now);
  assert.equal(act.stage, 'active');
  assert.equal(act.expiresInDays, 365);
  assert.match(act.meaning, /locked/);
  const facts = parseRdapDomain({ objectClassName: 'domain', status: ['active'], events: [
    { eventAction: 'registration', eventDate: '2015-03-01T00:00:00Z' },
    { eventAction: 'reregistration', eventDate: '2015-03-01T00:00:00Z' },
    { eventAction: 'transfer', eventDate: '2020-06-01T00:00:00Z' },
  ] }, { now });
  assert.equal(facts.reregistered.slice(0, 4), '2015');
  assert.equal(facts.transferred.slice(0, 4), '2020');
});

test('history handles one-sided date bounds, unknown registry states and reported versus verified sales', async () => {
  const { registrationHistory } = await import('../../js/dive/registration.js');
  const reg = { state: 'registered', created: '2012-05-01T00:00:00Z' };
  const sale = (lo, hi, extra = {}) => ({ tx_id: 'SYN-TX-0001', domain: 'example-history.com', date_bounds: { lo, hi }, source_reference: { title: 'synthetic source' }, ...extra });
  const noNull = h => assert.ok(!/null|undefined|NaN/.test(JSON.stringify([h.facts, h.interpretations, h.gaps])), JSON.stringify(h));
  // Upper bound only, before the current registration: it predates it, without claiming continuity.
  const upperBefore = registrationHistory(reg, [sale(null, '2008-06')]);
  assert.equal(upperBefore.relation, 'evidence_predates_current_registration');
  assert.match(upperBefore.facts.map(f => f.fact).join(' '), /on or before 2008-06/);
  assert.match(upperBefore.interpretations[0], /Whether it stayed registered in between is not established/);
  // Upper bound only, after the start: the order cannot be determined.
  assert.equal(registrationHistory(reg, [sale(null, '2015-01')]).relation, 'undetermined');
  // Lower bound only: after the start it is within; before the start it is undetermined.
  assert.equal(registrationHistory(reg, [sale('2013-02', null)]).relation, 'evidence_within_current_registration');
  const lowerOpen = registrationHistory(reg, [sale('2005-03', null)]);
  assert.equal(lowerOpen.relation, 'undetermined');
  assert.match(lowerOpen.interpretations[0], /on or after 2005-03/);
  assert.ok(lowerOpen.gaps.some(g => /lower or upper bound/.test(g)));
  // An undated sale is never placed in time, and no "between ... and null" text appears anywhere.
  const undated = registrationHistory(reg, [sale(null, null)]);
  assert.equal(undated.relation, 'unknown');
  assert.equal(undated.earliestDocumented, null);
  assert.ok(undated.gaps.some(g => /no usable date/.test(g)));
  for (const h of [upperBefore, lowerOpen, undated]) noNull(h);
  // Unknown registry states: no creation date is assumed and the state is named.
  for (const state of ['error', 'rate_limited', 'unsupported']) {
    const h = registrationHistory({ state }, [sale('2005-01', '2005-12')]);
    assert.equal(h.relation, 'unknown');
    assert.ok(h.gaps.some(g => g.includes(state.replace(/_/g, ' '))), h.gaps.join(' | '));
    noNull(h);
  }
  const noCreated = registrationHistory({ state: 'registered', created: null }, [sale('2005-01', '2005-12')]);
  assert.equal(noCreated.relation, 'unknown');
  assert.ok(noCreated.gaps.some(g => /does not publish a creation date/.test(g)));
  // Reported and verified sales keep distinct wording.
  const reported = registrationHistory(reg, [sale('2005-01', '2005-12', { evidence_status: 'REPORTED' })]);
  assert.equal(reported.earliestDocumented.kind, 'reported sale');
  assert.match(reported.facts[1].fact, /reported sale .*not independently verified/);
  assert.match(reported.interpretations[0], /^A reported sale/);
  const verified = registrationHistory(reg, [sale('2005-01', '2005-12', { evidence_status: 'VERIFIED' })]);
  assert.equal(verified.earliestDocumented.kind, 'verified sale');
  assert.doesNotMatch(verified.facts[1].fact, /not independently verified/);
  assert.match(verified.interpretations[0], /^A verified sale/);
});

test('history sets documented sales against the current registration and never calls the creation date the first registration', async () => {
  const { registrationHistory } = await import('../../js/dive/registration.js');
  const reg = { state: 'registered', created: '2012-05-01T00:00:00Z' };
  const sale = (from, to) => ({ tx_id: 'SYN-1', domain: 'example-history.com', date_bounds: { lo: from, hi: to }, source_reference: { title: 'synthetic source' } });
  const before = registrationHistory(reg, [sale('2005-01', '2005-12')]);
  assert.equal(before.relation, 'evidence_predates_current_registration');
  assert.match(before.interpretations[0], /held before the current record began/);
  assert.equal(registrationHistory(reg, [sale('2018-02', '2018-02')]).relation, 'evidence_within_current_registration');
  assert.equal(registrationHistory(reg, [sale('2012-01', '2012-12')]).relation, 'overlapping');
  const none = registrationHistory({ state: 'not_requested' }, []);
  assert.equal(none.relation, 'unknown');
  assert.ok(none.gaps.some(g => /first-ever registration date is not established/.test(g)));
  for (const h of [before, none]) assert.ok(!JSON.stringify(h).includes('first registered on'));
  // The engine attaches a history to every report, before and after lookups.
  const e = await engine();
  assert.ok((await e.analyze('voices.com', { now: NOW })).history);
});

test('extensions are chosen from the name\'s meaning, language, places and script, each with its reason', async () => {
  const e = await engine();
  const plan = async d => { const r = await e.analyze(d, { now: NOW }); return { r, p: await extensionPlan(r.identity, r.semantic, e.data, null, r.lexical) }; };
  const why = (p, ext) => p.find(x => x.extension === ext)?.reasons.map(r => r.kind) || [];
  const k = (await plan('kaffee.de')).p;
  assert.deepEqual(why(k, 'food'), ['industry']);
  assert.ok(why(k, 'at').includes('language') && why(k, 'ch').includes('language'));
  assert.ok(!k.some(x => x.extension === 'de'), 'the queried extension is not repeated');
  const law = (await plan('lawyers.com')).p;
  assert.ok(law.find(x => x.extension === 'law').reasons[0].text.includes('restricted'));
  assert.ok(why((await plan('germanycars.com')).p, 'de').includes('place'));
  const idn = (await plan('xn--mgbh0fb.com')).p;
  assert.ok(idn.some(x => x.extension === 'xn--wgbh1c' && why(idn, 'xn--wgbh1c').includes('script')));
  assert.ok(!(await plan('paint.com')).p.some(x => x.reasons.some(r => r.kind === 'script')), 'Latin labels get no script extensions');
  // A user selection keeps automatic reasons where they exist and is respected as given.
  const { r } = await plan('kaffee.de');
  const sel = await extensionPlan(r.identity, r.semantic, e.data, ['at', 'org'], r.lexical);
  assert.deepEqual(sel.map(x => [x.extension, x.reasons[0].kind]), [['at', 'language'], ['org', 'default']]);
  // The list never exceeds the configured maximum, and meaning-based additions survive trimming.
  const tld = await e.data.tld();
  assert.ok(k.length <= tld.cross_tld.max_extensions);
});

test('registry lookups fall back to DNS delegation, retry once, and space requests to one host', async () => {
  const { lookupRegistration, RequestLimiter, dnsDelegation } = await import('../../js/dive/registration.js');
  const e = await engine();
  const ns = name => ({ Status: 0, Answer: [{ name: name + '.', type: 2, data: 'ns1.example.net.' }] });
  // Unsupported extension, delegated in DNS: registered, without invented dates or registrar.
  const delegated = await lookupRegistration('example-dns.de', e.data, { fetchImpl: async url => mockResponse(200, ns('example-dns.de')), now: NOW });
  assert.equal(delegated.state, 'registered_dns');
  assert.equal(delegated.created, undefined);
  assert.equal(delegated.registrar, undefined);
  assert.match(delegated.registryNote, /No public RDAP service/);
  // A registry that fails twice (network error) falls back to DNS; one retry is made first.
  let calls = 0;
  const failing = async url => {
    if (url.includes('cloudflare-dns.com')) return mockResponse(200, { Status: 3 });
    calls++; throw new TypeError('Failed to fetch');
  };
  const r = await lookupRegistration('example-dns.io', e.data, { fetchImpl: failing, retryDelayMs: 1, now: NOW });
  assert.equal(calls, 2);
  assert.equal(r.state, 'not_in_dns');
  assert.match(r.registryNote, /Could not reach/);
  // A failure that is followed by a successful retry is an ordinary answer.
  let n = 0;
  const flaky = async url => (++n === 1 ? Promise.reject(new TypeError('Failed to fetch')) : mockResponse(404, {}));
  assert.equal((await lookupRegistration('example-dns.io', e.data, { fetchImpl: flaky, retryDelayMs: 1, now: NOW })).state, 'no_record');
  // An unclear DNS answer leaves the registry's own state unchanged.
  assert.equal(await dnsDelegation('x.de', { fetchImpl: async () => mockResponse(500, {}) }), 'unknown');
  const unknown = await lookupRegistration('example-dns.de', e.data, { fetchImpl: async () => mockResponse(500, {}), now: NOW });
  assert.equal(unknown.state, 'unsupported');
  // Concurrent requests to one host are spaced, not sent together.
  // With the clock standing still, each later request must wait for its own reserved slot.
  const waits = [];
  const lim = new RequestLimiter({ minGapMs: 700, now: () => 0, sleep: async ms => { waits.push(ms); } });
  await Promise.all([1, 2, 3].map(() => lim.run('rdap.example', async () => null)));
  assert.deepEqual(waits.sort((a, b) => a - b), [700, 1400]);
  // Another host is not held back by the first.
  await lim.run('rdap.other.example', async () => null);
  assert.equal(waits.length, 2);
});

test('the earliest web capture is historical evidence, never the first registration', async () => {
  const { archiveEarliest, registrationHistory } = await import('../../js/dive/registration.js');
  const found = await archiveEarliest('example-history.com', { fetchImpl: async () => mockResponse(200, { archived_snapshots: { closest: { available: true, status: '200', timestamp: '20010202025900', url: 'http://web.archive.org/web/20010202025900/http://example-history.com/' } } }) });
  assert.equal(found.state, 'found');
  assert.equal(found.date, '2001-02-02');
  assert.match(found.url, /^https:\/\/web\.archive\.org\//);
  assert.equal((await archiveEarliest('x.com', { fetchImpl: async () => mockResponse(200, { archived_snapshots: {} }) })).state, 'none');
  assert.equal((await archiveEarliest('x.com', { fetchImpl: async () => mockResponse(200, { archived_snapshots: {}, error: { code: 'timeout' } }) })).state, 'unknown');
  assert.equal((await archiveEarliest('x.com', { fetchImpl: async () => { throw new TypeError('Failed to fetch'); } })).state, 'unknown');
  // A capture before the current registration is reported as earlier use, without claiming continuity or a first registration.
  const h = registrationHistory({ state: 'registered', created: '2012-05-01T00:00:00Z' }, [], found);
  assert.equal(h.relation, 'evidence_predates_current_registration');
  assert.equal(h.firstRegistration.established, false);
  assert.ok(h.facts.some(f => /Earliest web capture of the name: 2001-02-02/.test(f.fact)));
  assert.match(h.interpretations.join(' '), /Whether it stayed registered in between is not established/);
  assert.ok(h.gaps.some(g => /not when it was first registered/.test(g)));
  // Without a capture, nothing is inferred.
  assert.ok(registrationHistory({ state: 'registered', created: '2012-05-01T00:00:00Z' }, [], { state: 'none' }).gaps.some(g => /says nothing about its registration history/.test(g)));
});

test('discovery: every extension in the inventory, independent of meaning, with coverage totals', async () => {
  const { discoveryInventory, discoverRegistrations, DISCOVERY_STATE_ORDER } = await import('../../js/dive/crosstld.js');
  const e = await engine();
  const report = await e.analyze('paint.com', { now: NOW });
  const inv = await discoveryInventory(report.identity, e.data);
  // Top-level extensions of every kind, unrelated to the name's meaning, and multi-label suffixes.
  for (const s of ['net', 'de', 'bio', 'science', 'aaa', 'co.uk', 'com.au']) assert.ok(inv.suffixes.includes(s), s);
  assert.ok(!inv.suffixes.includes('com'), 'the queried extension itself is not repeated');
  assert.ok(inv.topLevel > 1000 && inv.multiLabel > 300);
  assert.equal(inv.total, inv.withRdap + inv.dnsOnly);

  const seen = [];
  const fetchImpl = async url => {
    seen.push(url);
    if (url.includes('cloudflare-dns.com')) {
      const name = decodeURIComponent(url.match(/name=([^&]+)/)[1]);
      return name === 'paint.de' ? mockResponse(200, { Status: 0, Answer: [{ type: 2, name: 'paint.de.', data: 'ns1.example.' }] }) : mockResponse(200, { Status: 3 });
    }
    if (url.includes('/domain/paint.bio') || url.includes('/domain/paint.aaa') || url.includes('/domain/paint.co.uk')) return mockResponse(200, rdapBody);
    if (url.includes('/domain/paint.xyz')) return mockResponse(429, {});
    if (url.includes('/domain/paint.net')) throw new TypeError('Failed to fetch');
    return mockResponse(404, {});
  };
  const limiter = new RequestLimiter({ maxConcurrent: 64, minGapMs: 0 });
  const progress = [];
  const out = await discoverRegistrations(report.identity, e.data, { fetchImpl, limiter, now: NOW, onProgress: p => progress.push(p.checked) });
  const by = s => out.results.find(r => r.suffix === s);
  // Registered names are found on semantically unrelated extensions (a brand TLD, .bio) and on a
  // multi-label suffix; .de has no RDAP service, so its registration is DNS evidence only.
  assert.equal(by('bio').state, 'registered');
  assert.equal(by('aaa').state, 'registered');
  assert.equal(by('co.uk').state, 'registered');
  assert.equal(by('de').state, 'registered_dns');
  assert.equal(by('de').group, 'dns_evidence');
  // No record, no DNS, rate limits and failures are never availability.
  assert.equal(by('org').group, 'no_record');
  assert.equal(by('xyz').state, 'rate_limited');
  assert.equal(by('xyz').group, 'unknown');
  assert.ok(['unknown', 'dns_absent'].includes(by('net').group), 'a failed registry request falls back to DNS and never becomes "available"');
  assert.doesNotMatch(JSON.stringify(out), /"available"/);
  // Registered first, in the fixed state order.
  const idx = out.results.map(r => DISCOVERY_STATE_ORDER.indexOf(r.state));
  assert.deepEqual(idx, [...idx].sort((a, b) => a - b));
  assert.equal(out.results[0].state, 'registered');
  // Coverage reports checked / total and is not complete while anything is undetermined.
  assert.equal(out.coverage.checked, inv.total);
  assert.equal(out.coverage.total, inv.total);
  assert.equal(out.coverage.confirmed, 3);
  assert.equal(out.coverage.dnsEvidence, 1);
  assert.equal(out.coverage.complete, false);
  assert.match(out.coverage.statement, new RegExp(`Checked ${inv.total} of the ${inv.total} extensions in the inventory`));
  assert.match(out.coverage.statement, /confirmed by a registry record; \d+ more delegated in DNS but not registry-confirmed/);
  assert.ok(out.coverage.limits.some(l => /not every possible registration suffix|incomplete/.test(l)));
  assert.ok(out.coverage.limits.some(l => /not proof of availability/.test(l)));
  assert.equal(progress.length, inv.total);
  // Requests name only the exact label under each suffix.
  assert.ok(seen.every(u => /paint\.[a-z0-9.-]+/i.test(decodeURIComponent(u))));
});

test('discovery: an aborted scan stops early and reports partial coverage', async () => {
  const { discoverRegistrations } = await import('../../js/dive/crosstld.js');
  const e = await engine();
  const report = await e.analyze('paint.com', { now: NOW });
  const ctrl = new AbortController();
  let n = 0;
  const fetchImpl = async () => { if (++n >= 40) ctrl.abort(); return mockResponse(404, {}); };
  const out = await discoverRegistrations(report.identity, e.data, { fetchImpl, limiter: new RequestLimiter({ maxConcurrent: 64, minGapMs: 0 }), signal: ctrl.signal, batchSize: 30, now: NOW });
  assert.equal(out.coverage.stopped, true);
  assert.ok(out.coverage.checked < out.coverage.total);
  assert.match(out.coverage.statement, /stopped before the end/);
  assert.match(out.coverage.limits[0], /incomplete/);
});

test('limiter: per-host spacing can differ for a public DNS resolver', async () => {
  let t = 0;
  const waits = [];
  const limiter = new RequestLimiter({ maxConcurrent: 1, minGapMs: 700, hostGapMs: { 'cloudflare-dns.com': 120 }, now: () => t, sleep: async ms => { waits.push(ms); t += ms; } });
  await limiter.run('cloudflare-dns.com', async () => {});
  await limiter.run('cloudflare-dns.com', async () => {});
  await limiter.run('rdap.example', async () => {});
  await limiter.run('rdap.example', async () => {});
  assert.deepEqual(waits, [120, 700]);
});

test('discovery order: default extensions first, then interleaved by registry server, DNS-only last; nothing dropped', async () => {
  const { discoveryInventory, discoveryOrder } = await import('../../js/dive/crosstld.js');
  const e = await engine();
  const report = await e.analyze('paint.com', { now: NOW });
  const inv = await discoveryInventory(report.identity, e.data);
  const order = await discoveryOrder(inv.suffixes, e.data);
  assert.deepEqual([...order].sort(), [...inv.suffixes].sort());
  assert.deepEqual(order.slice(0, 3), ['net', 'org', 'io']);
  const [rdap, tld] = await Promise.all([e.data.rdap(), e.data.tld()]);
  const hasRdap = s => !!(rdap.servers[s.split('.').pop()] || tld.rdap_supplement?.servers?.[s.split('.').pop()]);
  const defaults = new Set(tld.cross_tld.default);
  const firstDnsOnly = order.findIndex(s => !hasRdap(s) && !defaults.has(s));
  assert.ok(firstDnsOnly > order.indexOf('bio') && order.slice(firstDnsOnly).every(s => !hasRdap(s)), 'DNS-only suffixes after RDAP ones');
});
