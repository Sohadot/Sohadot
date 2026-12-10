// DIVE module 6 — Cross-TLD Intelligence.
//
// Input:  the label, the configured extension set (user-adjustable), the
//         registration module and optional usage sources.
// Output: per-extension registration state and usage state, and an
//         observational adoption summary.
// Registration states: registered · no_record · reserved · restricted ·
//         unsupported · rate_limited · error (see registration.js).
// Usage states: active · redirect · parked · for_sale · inactive ·
//         no_address · resolves · unknown. Without the server-side probe the
//         browser can observe only DNS address records (resolves /
//         no_address) and parking nameservers (parked); it never fetches
//         third-party web pages.
// Rules:  registration is not adoption; DNS absence is not availability;
//         no financial multiplier is derived from any count.

import { lookupRegistration } from './registration.js';
import { registrableDomain } from './identity.js';

const COUNTRY_ALIASES = { america: 'us', usa: 'us', england: 'uk', scotland: 'uk', wales: 'uk', britain: 'uk', europe: 'eu', emirates: 'ae', swiss: 'ch' };
const LANGUAGE_NAME = { de: 'German', fr: 'French', es: 'Spanish', it: 'Italian', pt: 'Portuguese' };
const norm = t => String(t || '').toLowerCase().replace(/[^a-z]/g, '');

// The extensions to check, each with the reasons it was chosen. The selection follows the
// name's meaning (industries), language (glossary attribution), places (country names) and
// script (internationalised country extensions). A reason explains why an extension is
// worth checking; it says nothing about demand or value there.
export async function extensionPlan(identity, semantic, data, selected = null, lexical = null) {
  const tld = await data.tld();
  const psl = await data.psl();
  const max = tld.cross_tld.max_extensions;
  const plan = new Map();
  const reason = (ext, why) => {
    ext = String(ext).toLowerCase().replace(/^\./, '');
    if (!ext) return;
    if (!plan.has(ext)) plan.set(ext, { extension: ext, reasons: [], kind: why.kind });
    const p = plan.get(ext);
    if (!p.reasons.some(r => r.text === why.text)) p.reasons.push(why);
  };
  if (selected) {
    // Keep the automatic reasons for extensions the user kept; mark the others as chosen.
    const auto = new Map((await extensionPlan(identity, semantic, data, null, lexical)).map(p => [p.extension, p]));
    for (const e of selected) {
      const k = String(e).toLowerCase().replace(/^\./, '');
      if (auto.has(k)) for (const r of auto.get(k).reasons) reason(k, r);
      else reason(k, { kind: 'selected', text: 'chosen by you' });
    }
  } else {
    const added = [];
    const addSemantic = (ext, why) => { if (tld.profiles[ext]) { added.push(ext); reason(ext, why); } };
    // Industry and restricted extensions whose purpose matches a linked industry.
    for (const ind of semantic?.industries || []) {
      for (const [ext, p] of Object.entries(tld.profiles)) {
        if (!(p.semantic || []).includes(ind.id)) continue;
        if (p.class === 'new_gtld') addSemantic(ext, { kind: 'industry', text: `industry: ${ind.label}` });
        else if (p.class === 'sponsored_or_restricted' && ind.strength === 'direct' && !['gov', 'mil', 'int', 'edu'].includes(ext)) addSemantic(ext, { kind: 'industry', text: `industry: ${ind.label} (restricted extension)` });
      }
    }
    // Languages of glossary words.
    const langs = new Set((semantic?.meanings || []).flatMap(m => (m.translation || []).map(t => t.lang)));
    for (const lang of langs) {
      for (const ext of tld.cross_tld.language_extensions?.[lang] || []) addSemantic(ext, { kind: 'language', text: `language: ${LANGUAGE_NAME[lang] || lang} word in the name` });
    }
    // Country names in the name.
    const byCountry = new Map(Object.entries(tld.profiles).filter(([e, p]) => p.country && !e.includes('.') && !e.startsWith('xn--')).map(([e, p]) => [norm(p.country), e]));
    for (const seg of lexical?.segments || []) {
      if (seg.geo !== 'country') continue;
      const ext = COUNTRY_ALIASES[seg.text] || byCountry.get(norm(seg.text));
      if (ext) addSemantic(ext, { kind: 'place', text: `place: "${seg.text}" names a country` });
    }
    // Internationalised country extensions in the label's own script.
    const scripts = identity.scripts?.scripts || [];
    if (identity.isIDN && !scripts.includes('Latin')) {
      for (const [ext, p] of Object.entries(tld.profiles)) {
        if (p.script && scripts.includes(p.script)) addSemantic(ext, { kind: 'script', text: `script: ${p.script} country extension (.${p.unicode || ext})` });
      }
    }
    // Defaults fill the remaining places; they are dropped first when the list is full.
    const room = Math.max(6, max - new Set(added).size);
    for (const e of tld.cross_tld.default.slice(0, room)) reason(e, { kind: 'default', text: 'default set' });
  }
  const label = identity.label;
  const ordered = selected ? [...plan.values()] : [...plan.values()].sort((a, b) => (a.kind === 'default' ? 0 : 1) - (b.kind === 'default' ? 0 : 1));
  return ordered
    .filter(p => p.extension !== identity.suffix)
    .filter(p => {
      const r = registrableDomain(`${label}.${p.extension}`, psl, { icannOnly: true });
      return r.registrable === `${label}.${p.extension}`;
    })
    .slice(0, max);
}

export async function extensionSet(identity, semantic, data, selected = null, lexical = null) {
  return (await extensionPlan(identity, semantic, data, selected, lexical)).map(p => p.extension);
}

export async function dohAddressState(domain, { fetchImpl = globalThis.fetch, timeoutMs = 6000 } = {}) {
  // Cloudflare DNS-over-HTTPS JSON API. Reports only whether an address
  // record exists; it does not contact the domain's own servers.
  const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = ctrl ? setTimeout(() => ctrl.abort(), timeoutMs) : null;
  try {
    const res = await fetchImpl(`https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(domain)}&type=A`, { headers: { accept: 'application/dns-json' }, credentials: 'omit', referrerPolicy: 'no-referrer', signal: ctrl?.signal });
    if (!res.ok) return { state: 'unknown', source: 'DNS over HTTPS (Cloudflare)', message: `DNS query failed (HTTP ${res.status})` };
    const j = await res.json();
    const answers = (j.Answer || []).filter(a => a.type === 1 || a.type === 5);
    if (j.Status === 0 && answers.length) return { state: 'resolves', source: 'DNS over HTTPS (Cloudflare)', message: 'DNS returns an address; site content was not inspected.' };
    return { state: 'no_address', source: 'DNS over HTTPS (Cloudflare)', message: 'DNS returns no address record. This says nothing about availability.' };
  } catch {
    return { state: 'unknown', source: 'DNS over HTTPS (Cloudflare)', message: 'DNS query failed.' };
  } finally { if (timer) clearTimeout(timer); }
}

export async function probeUsage(domain, { endpoint, fetchImpl = globalThis.fetch, timeoutMs = 9000 } = {}) {
  // Server-side usage probe (workers/dive-lookup). Only used when an
  // authorised endpoint is configured.
  const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = ctrl ? setTimeout(() => ctrl.abort(), timeoutMs) : null;
  try {
    const res = await fetchImpl(`${endpoint}?domain=${encodeURIComponent(domain)}`, { credentials: 'omit', signal: ctrl?.signal });
    if (!res.ok) return { state: 'unknown', source: 'DIVE usage probe', message: `Usage probe answered HTTP ${res.status}` };
    const j = await res.json();
    return { state: j.state || 'unknown', source: 'DIVE usage probe', message: j.detail || '', redirectTo: j.redirectTo || null, observedAt: j.observedAt || null };
  } catch {
    return { state: 'unknown', source: 'DIVE usage probe', message: 'Usage probe failed.' };
  } finally { if (timer) clearTimeout(timer); }
}

export async function analyzeCrossTld(identity, semantic, data, { extensions = null, lexical = null, fetchImpl = globalThis.fetch, limiter = null, usageEndpoint = null, includeDns = true, onProgress = null, now = new Date() } = {}) {
  const plan = await extensionPlan(identity, semantic, data, extensions, lexical);
  const exts = plan.map(p => p.extension);
  const why = new Map(plan.map(p => [p.extension, p.reasons]));
  const tld = await data.tld();
  const results = [];
  await Promise.all(exts.map(async ext => {
    const domain = `${identity.label}.${ext}`;
    const reg = await lookupRegistration(domain, data, { fetchImpl, limiter, now });
    const profile = tld.profiles[ext] || null;
    let registration = { state: reg.state, created: reg.created || null, registrar: reg.registrar?.name || null, message: reg.message || null };
    if (reg.state === 'no_record' && profile?.restricted) registration = { ...registration, state: 'restricted', message: `No record returned; .${ext} is restricted (${profile.restricted}).` };
    let usage = { state: 'unknown', source: null, message: 'Not observed.' };
    if (reg.state === 'registered' || reg.state === 'registered_dns') {
      if (reg.parkingIndicator) usage = { state: 'parked', source: 'RDAP nameservers', message: `Nameservers belong to a parking or sale service (${reg.parkingIndicator}).` };
      if (usageEndpoint) usage = await probeUsage(domain, { endpoint: usageEndpoint, fetchImpl });
      else if (includeDns && usage.state === 'unknown') usage = await dohAddressState(domain, { fetchImpl });
    }
    const row = { extension: ext, domain, registration, usage, extensionClass: profile?.class || 'unknown', reasons: why.get(ext) || [] };
    results.push(row);
    onProgress?.(row);
  }));
  results.sort((a, b) => exts.indexOf(a.extension) - exts.indexOf(b.extension));
  return { results, summary: adoptionSummary(results), extensions: exts, plan, usageProbe: usageEndpoint ? 'active' : 'not_activated' };
}

export function adoptionSummary(results) {
  const checked = results.filter(r => ['registered', 'registered_dns', 'no_record', 'restricted'].includes(r.registration.state));
  const registered = results.filter(r => ['registered', 'registered_dns'].includes(r.registration.state));
  const active = registered.filter(r => r.usage.state === 'active');
  const parked = registered.filter(r => ['parked', 'for_sale'].includes(r.usage.state));
  const resolving = registered.filter(r => r.usage.state === 'resolves');
  const unresolved = results.length - checked.length;
  // Observational levels with explicit thresholds over the CHECKED set only.
  let level = 'not_determined';
  if (checked.length >= 5) {
    const share = registered.length / checked.length;
    level = share === 0 ? 'none_observed' : share < 0.25 ? 'limited' : share < 0.6 ? 'moderate' : 'extensive';
  }
  return {
    checked: checked.length, registered: registered.length, active: active.length, parked: parked.length, resolving: resolving.length, unresolved,
    registrationLevel: level,
    statement: checked.length
      ? `Registered on ${registered.length} of ${checked.length} extensions with a definite registry answer${unresolved ? ` (${unresolved} could not be checked)` : ''}. ${active.length ? `${active.length} show active use.` : parked.length ? `${parked.length} show parking or sale indicators.` : resolving.length ? `${resolving.length} resolve in DNS; their content was not inspected.` : ''}`.trim()
      : 'No extension returned a definite registry answer.',
    caution: 'Registration counts describe how widely the name is held, not how widely it is used, and carry no price effect in this engine.',
  };
}
