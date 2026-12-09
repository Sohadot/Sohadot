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

export async function extensionSet(identity, semantic, data, selected = null) {
  const tld = await data.tld();
  const psl = await data.psl();
  const max = tld.cross_tld.max_extensions;
  let list = selected ? [...selected] : [...tld.cross_tld.default];
  if (!selected) {
    const ind = new Set((semantic?.industries || []).map(i => i.id));
    for (const [ext, p] of Object.entries(tld.profiles)) {
      if (p.class === 'new_gtld' && (p.semantic || []).some(s => ind.has(s)) && !list.includes(ext)) list.push(ext);
    }
  }
  const label = identity.label;
  return list
    .map(e => String(e).toLowerCase().replace(/^\./, ''))
    .filter((e, i, arr) => e && arr.indexOf(e) === i && e !== identity.suffix)
    .filter(e => {
      const r = registrableDomain(`${label}.${e}`, psl, { icannOnly: true });
      return r.registrable === `${label}.${e}`;
    })
    .slice(0, max);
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

export async function analyzeCrossTld(identity, semantic, data, { extensions = null, fetchImpl = globalThis.fetch, limiter = null, usageEndpoint = null, includeDns = true, onProgress = null, now = new Date() } = {}) {
  const exts = await extensionSet(identity, semantic, data, extensions);
  const tld = await data.tld();
  const results = [];
  await Promise.all(exts.map(async ext => {
    const domain = `${identity.label}.${ext}`;
    const reg = await lookupRegistration(domain, data, { fetchImpl, limiter, now });
    const profile = tld.profiles[ext] || null;
    let registration = { state: reg.state, created: reg.created || null, registrar: reg.registrar?.name || null, message: reg.message || null };
    if (reg.state === 'no_record' && profile?.restricted) registration = { ...registration, state: 'restricted', message: `No record returned; .${ext} is restricted (${profile.restricted}).` };
    let usage = { state: 'unknown', source: null, message: 'Not observed.' };
    if (reg.state === 'registered') {
      if (reg.parkingIndicator) usage = { state: 'parked', source: 'RDAP nameservers', message: `Nameservers belong to a parking or sale service (${reg.parkingIndicator}).` };
      if (usageEndpoint) usage = await probeUsage(domain, { endpoint: usageEndpoint, fetchImpl });
      else if (includeDns && usage.state === 'unknown') usage = await dohAddressState(domain, { fetchImpl });
    }
    const row = { extension: ext, domain, registration, usage, extensionClass: profile?.class || 'unknown' };
    results.push(row);
    onProgress?.(row);
  }));
  results.sort((a, b) => exts.indexOf(a.extension) - exts.indexOf(b.extension));
  return { results, summary: adoptionSummary(results), extensions: exts, usageProbe: usageEndpoint ? 'active' : 'not_activated' };
}

export function adoptionSummary(results) {
  const checked = results.filter(r => ['registered', 'no_record', 'restricted'].includes(r.registration.state));
  const registered = results.filter(r => r.registration.state === 'registered');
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
