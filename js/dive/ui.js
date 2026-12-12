// SOHADOT Domain Intelligence & Valuation Engine (DIVE) V3 — page interface.
//
// Renders the engine's report as progressive sections. Every value that comes
// from the engine, the input or an external service is escaped before it is
// written to the page. External lookups (registry RDAP, Cloudflare DNS) run
// only when the visitor asks for them, from the visitor's own browser.

import { createEngine } from './engine.js';
import { browserFetchJson, DIVE_VERSION } from './data.js';
import { extensionPlan } from './crosstld.js';
import { analyzePortfolio, portfolioCsv, portfolioJson, MAX_PORTFOLIO } from './portfolio.js';

const $ = id => document.getElementById(id);
const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ESC[c]);
const words = s => esc(String(s ?? '').replace(/_/g, ' '));
const usd = n => (typeof n === 'number' && Number.isFinite(n)) ? `$${n.toLocaleString('en-US')}` : '—';
const safeUrl = u => (/^https:\/\//i.test(String(u || '')) ? esc(u) : null);
const list = (items, fn) => items.length ? `<ul class="dv-list">${items.map(x => `<li>${fn(x)}</li>`).join('')}</ul>` : '';
const level = (lv, text = lv) => `<span class="dv-level dv-${esc(String(lv).replace(/[^a-z_]/gi, ''))}">${words(text)}</span>`;
const factList = facts => list(facts || [], f => `${esc(f.fact)} <span class="dv-src">${esc(f.source)}</span>`);
// A lookup source is an object ({ registryHost, basis, dns }); it is written out field by field.
const sourceText = src => (!src ? 'none' : typeof src === 'string' ? src
  : [src.registryHost ? `registry RDAP at ${src.registryHost}` : null, src.basis, src.dns].filter(Boolean).join(' · ') || 'none');

const DISCLOSURE = {
  experimental: 'Experimental intelligence engine. Price accuracy has not yet been independently validated. No validated market price is shown: a figure, where given, is a provisional model estimate from stated assumptions and is labelled as such.',
  lookup: 'Registry checks send this domain name from your browser directly to the public RDAP service of each registry, and, for other extensions and registries that cannot be queried, to Cloudflare DNS over HTTPS. The Internet Archive is asked for its earliest capture of the name. The name is not sent to SOHADOT, and this page loads no analytics or advertising code. These services may log the request under their own policies. Nothing is sent until you press the button.',
};

let engine = null;
let current = null;

// Evidence kinds shown next to each list, so a reader can tell what was observed from what
// was reasoned. Text labels, not colour alone, carry the distinction.
export const EVIDENCE_KINDS = {
  fact: ['Recorded fact', 'Read from a cited reference or registry record (dictionary, registry, character analysis).'],
  reported: ['Reported evidence', 'A sale or event as reported by its source; not every report has been independently verified.'],
  interpretation: ['Interpretation', 'Reasoned by the engine from the facts; a possibility, not an observation.'],
  context: ['Context', 'Background observations about the market; not evidence about this name.'],
  unknown: ['Unknown', 'Not established by the available sources.'],
  insufficient: ['Insufficient evidence', 'The evidence needed for this conclusion is not available; nothing is substituted.'],
};
const kind = k => `<span class="dv-kind dv-kind-${k}" title="${esc(EVIDENCE_KINDS[k][1])}">${esc(EVIDENCE_KINDS[k][0])}</span>`;
const kindLegend = () => `<details class="dv-legend"><summary>How to read the labels</summary><dl class="dv-dl">${Object.keys(EVIDENCE_KINDS).map(k => `<dt>${kind(k)}</dt><dd>${esc(EVIDENCE_KINDS[k][1])}</dd>`).join('')}</dl></details>`;
const DIM_KIND = { assessed: 'interpretation', estimated: 'interpretation', evidence_insufficient: 'insufficient', indicators_only: 'interpretation', not_applicable: 'unknown' };

function section(id, kicker, title, body, { open = true } = {}) {
  return `<details class="dv-section" id="dv-${id}"${open ? ' open' : ''}>
    <summary><span class="block-kicker">${esc(kicker)}</span><span class="dv-title">${esc(title)}</span></summary>
    <div class="dv-body">${body}</div>
  </details>`;
}

function limitations(items) {
  return items?.length ? `<div class="dv-limits"><strong>Limitations</strong>${list(items, esc)}</div>` : '';
}

function renderIdentity(r) {
  const id = r.identity;
  const rows = [
    ['Registrable domain', esc(id.registrable.unicode) + (id.isIDN ? ` <span class="dv-src">${esc(id.registrable.ascii)}</span>` : '')],
    ['Name (label)', esc(id.labelUnicode)],
    ['Extension', `.${esc(id.suffixUnicode)} <span class="dv-src">${words(id.extension?.className || id.extension?.class || '')}</span>`],
    ['Length', `${esc(id.length)} characters`],
    ['Script', esc(id.scripts.scripts.join(', ')) + (id.scripts.mixed ? ' · mixed scripts' : '') + (id.scripts.confusable ? ' · contains look-alike characters' : '')],
  ];
  if (id.subdomain) rows.push(['Subdomain removed', esc(id.subdomain)]);
  return `<p>${kind('fact')} <span class="dv-src">from the registry's RDAP record</span></p><dl class="dv-dl">${rows.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${v}</dd>`).join('')}</dl>
    ${id.notes?.length ? `<div class="dv-note">${list(id.notes, esc)}</div>` : ''}
    ${id.facts?.length ? `<div class="dv-label">${kind('fact')}</div>` : ''}${factList(id.facts)}`;
}

function renderLexical(r) {
  const lx = r.lexical, sm = r.semantic;
  const segs = lx.segments.map(s => `<span class="dv-seg dv-seg-${esc(s.kind)}" title="${words(s.kind)}">${esc(s.text)}</span>`).join('<span class="dv-plus">+</span>');
  const segRows = lx.segments.filter(s => s.kind === 'word').map(s =>
    `<tr><td>${esc(s.text)}</td><td>${words(s.rarity || '')}</td><td>${words(s.register || '')}</td><td>${esc((s.sources || []).join('; '))}</td></tr>`).join('');
  const meanings = list(sm.meanings, m => `<strong>${esc(m.word)}</strong>: ${esc(m.gloss)} <span class="dv-src">${esc(m.source)}</span>`);
  return `<div class="dv-grid2">
      <div><div class="dv-label">Classification</div><div class="dv-big">${words(lx.status)}</div>
        <div class="dv-segs">${segs || esc(lx.form)}</div>
        ${lx.ambiguity?.ambiguous ? `<p class="dv-note">Ambiguous reading: ${esc(lx.ambiguity.readings.join(' / '))}</p>` : ''}</div>
      <div><dl class="dv-dl">
        <dt>Register</dt><dd>${words(lx.register?.register)} <span class="dv-src">${esc(lx.register?.basis)}</span></dd>
        <dt>Rarity</dt><dd>${words(lx.rarity)}</dd>
        <dt>Pronounceability</dt><dd>${words(lx.pronounceability?.level)}</dd>
        <dt>Clarity</dt><dd>${level(sm.clarity.level)} <span class="dv-src">${esc(sm.clarity.reason)}</span></dd>
        <dt>Specificity</dt><dd>${words(sm.specificity.level)} <span class="dv-src">${esc(sm.specificity.reason)}</span></dd>
        <dt>Memorability</dt><dd>${words(sm.memorability.level)}</dd>
        ${sm.coherence ? `<dt>Coherence</dt><dd>${words(sm.coherence.level)} <span class="dv-src">${esc(sm.coherence.reason)}</span></dd>` : ''}
        <dt>Extension fit</dt><dd>${level(sm.extensionFit.level)} <span class="dv-src">${esc(sm.extensionFit.reason)}</span></dd>
      </dl></div>
    </div>
    ${segRows ? `<div class="table-scroll"><table class="ref-table dv-table"><thead><tr><th>Word</th><th>Rarity</th><th>Register</th><th>Source</th></tr></thead><tbody>${segRows}</tbody></table></div>` : ''}
    ${meanings ? `<div class="dv-label">${kind('fact')} Meanings</div>${meanings}` : ''}
    ${sm.industries.length ? `<div class="dv-label">${kind('interpretation')} Industry relevance</div>${list(sm.industries, i => `<strong>${esc(i.label)}</strong> ${level(i.strength)} <span class="dv-src">${esc((i.evidence || []).map(e => e.via).join('; '))}</span>`)}` : ''}
    ${sm.interpretations?.length || lx.interpretations?.length ? `<div class="dv-label">${kind('interpretation')} Interpretation</div>${list([...(lx.interpretations || []), ...(sm.interpretations || [])], esc)}` : ''}
    ${limitations([...(lx.limitations || []), ...(sm.limitations || [])])}`;
}

// Registry answers in plain words, with what a reader can do next. None of them states that a
// name is available: only a registrar can confirm that at the moment of registration.
const REG_STATES = {
  registered: ['Registered', 'Held by someone: contact the owner or a marketplace listing.'],
  registered_dns: ['Registered (DNS)', 'Delegated in DNS, so held by someone; registry dates were not available.'],
  no_record: ['No record found', 'Not proof of availability: check with a registrar.'],
  restricted: ['No record · eligibility rules', 'Registration needs eligibility; check with a registrar.'],
  not_in_dns: ['Not in DNS', 'Registry not checked; not proof of availability. Check with a registrar.'],
  unsupported: ['Not checkable here', 'No public registry service and no DNS answer; check with a registrar.'],
  rate_limited: ['Try again later', 'The registry asked for fewer requests.'],
  error: ['Lookup failed', 'The registry and DNS could not be reached; nothing is inferred.'],
  reserved: ['Reserved', 'Reserved by Internet standards; never registrable.'],
};
const regLabel = st => level(st, REG_STATES[st]?.[0] || String(st));
// Other-extension rows are looked up in ASCII (Punycode) but shown as the reader typed the name.
const extName = (r, x) => `${r.identity.isIDN ? r.identity.labelUnicode : x.domain.split('.')[0]}.${x.extension}`;
const extCell = (r, x) => `${esc(extName(r, x))}${r.identity.isIDN ? ` <span class="dv-src">${esc(x.domain)}</span>` : ''}`;

function historyHtml(h) {
  if (!h) return '';
  return `<div class="dv-label">Registration history</div>
    ${h.facts.length ? `<p>${kind(h.facts.some(f => f.source !== 'RDAP') ? 'reported' : 'fact')}</p>${factList(h.facts)}` : ''}
    ${h.interpretations.length ? `<p>${kind('interpretation')}</p>${list(h.interpretations, esc)}` : ''}
    <p>${kind('unknown')}</p>${list(h.gaps, esc)}`;
}

function renderRegistration(r) {
  const reg = r.registration;
  if (!reg || reg.state === 'not_requested') {
    return `<p class="method-text">Registry facts are not part of the automatic analysis. They are fetched only when you ask.</p>${historyHtml(r.history)}`;
  }
  if (reg.state !== 'registered') {
    return `<p>${regLabel(reg.state)} ${esc(reg.message)}</p>${reg.registryNote ? `<p class="dv-src">Registry: ${esc(reg.registryNote)}</p>` : ''}<p class="dv-src">Source: ${esc(sourceText(reg.source))} · ${esc(reg.retrievedAt)}</p>${historyHtml(r.history)}`;
  }
  const rows = [
    ['Current registration created', reg.created ? esc(reg.created.slice(0, 10)) : 'not published'],
    ['Current registration age', reg.currentRegistrationAgeYears !== null ? `${esc(reg.currentRegistrationAgeYears)} years` : '—'],
    ['Last updated', reg.changed ? esc(reg.changed.slice(0, 10)) : 'not published'],
    ['Expires', reg.expires ? esc(reg.expires.slice(0, 10)) : 'not published'],
    ['Registrar', esc(reg.registrar?.name || 'not published')],
    ['Lifecycle', reg.lifecycle ? `${esc(reg.lifecycle.meaning)} <span class="dv-src">${esc(reg.lifecycle.limit)}</span>` : '—'],
    ['Re-registration recorded', reg.reregistered ? esc(reg.reregistered.slice(0, 10)) : 'none published'],
    ['Registrar transfer recorded', reg.transferred ? esc(reg.transferred.slice(0, 10)) : 'none published'],
    ['Status', esc((reg.status || []).join(', ') || '—')],
    ['DNSSEC', reg.dnssec === null ? 'not published' : reg.dnssec ? 'signed' : 'unsigned'],
  ];
  return `<dl class="dv-dl">${rows.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${v}</dd>`).join('')}</dl>
    ${reg.parkingIndicator ? `<p class="dv-note">Nameservers belong to a parking or sale service (${esc(reg.parkingIndicator)}).</p>` : ''}
    <div class="dv-label">What this does and does not show</div>
    ${list([reg.interpretation.age, reg.interpretation.reregistration, reg.interpretation.transfer, reg.interpretation.firstRegistration, reg.interpretation.continuity].filter(Boolean), esc)}
    ${historyHtml(r.history)}
    <p class="dv-src">Source: ${esc(sourceText(reg.source))} · retrieved ${esc(reg.retrievedAt)}. Registrant contact data is never requested or shown.</p>`;
}

function renderCrossTld(r) {
  const ct = r.crossTld;
  if (!ct) return `<p class="method-text">The same name on other extensions is checked only when you ask. Choose the extensions below.</p>`;
  const why = x => (x.reasons || []).filter(r => r.kind !== 'default').map(r => r.text).join('; ');
  const rows = ct.results.map(x => `<tr><td>${extCell(r, x)}${why(x) ? `<div class="dv-src">${esc(why(x))}</div>` : ''}</td><td>${regLabel(x.registration.state)}</td><td>${x.registration.created ? esc(x.registration.created.slice(0, 10)) : '—'}</td><td>${['registered', 'registered_dns'].includes(x.registration.state) ? level(x.usage.state) : '—'}</td><td class="dv-src">${esc(x.registration.message || x.usage.message || '')}</td></tr>`).join('');
  return `<p><strong>${esc(ct.summary.statement)}</strong></p>
    <p class="dv-note">${esc(ct.summary.caution)}</p>
    <div class="table-scroll"><table class="ref-table dv-table"><thead><tr><th>Domain</th><th>Registry answer</th><th>Created</th><th>Usage</th><th>Detail</th></tr></thead><tbody>${rows}</tbody></table></div>
    <p class="dv-src">"No record" never means available: names can be reserved, premium, blocked or restricted. Extensions beyond the default set are chosen from the name's industries, languages, places and script; a reason says why an extension is worth checking, not that there is demand there. Usage is limited to DNS resolution and parking indicators${ct.usageProbe === 'active' ? '' : '; website content is not inspected'}.</p>`;
}

function renderCommercial(r) {
  const c = r.commercial;
  const suit = Object.entries(c.suitability).map(([k, v]) => `<dt>${esc(k)} naming</dt><dd>${level(v.level)} <span class="dv-src">${esc(v.reasons.join(', '))}</span>${v.rightsNote ? `<div class="dv-src">${esc(v.rightsNote)}</div>` : ''}</dd>`).join('');
  return `<dl class="dv-dl">${suit}<dt>Market breadth</dt><dd>${words(c.breadth.level)} <span class="dv-src">${esc(c.breadth.reason)}</span></dd></dl>
    ${c.buyers.length ? `<div class="dv-label">${kind('interpretation')} Possible buyer categories (not identified buyers)</div>${list(c.buyers, b => `${esc(b.category)} <span class="dv-src">${esc(b.basis)}</span>`)}` : '<p>No buyer category follows from the name\'s meaning.</p>'}
    ${c.useCases.length ? `<div class="dv-label">${kind('interpretation')} Use cases</div>${list(c.useCases, u => `${esc(u.useCase)}${u.tentative ? ' (tentative)' : ''} <span class="dv-src">${esc(u.basis)}</span>`)}` : ''}
    ${c.brandArchitecture.length ? `<div class="dv-label">${kind('interpretation')} Brand architecture</div>${list(c.brandArchitecture, b => `${esc(b.option)} <span class="dv-src">${esc(b.basis)}</span>`)}` : ''}
    ${c.strategic.length ? `<div class="dv-label">${kind('interpretation')} Strategic indicators</div>${list(c.strategic, s => `${esc(s.indicator)} <span class="dv-src">${esc(s.meaning)}</span>`)}` : ''}
    ${limitations(c.limitations)}`;
}

function compRow(c, { own = false } = {}) {
  const src = safeUrl(c.source_reference?.url);
  const title = esc(c.source_reference?.title || 'source');
  return `<li class="dv-comp">
    <div class="dv-comp-head"><span class="comp-name">${esc(c.displayDomain)}</span>
      ${own ? '<span class="dv-class">Sale of this domain</span>' : `<span class="dv-class dv-class-${esc(c.relevance)}">Class ${esc(c.relevance)} · ${esc(c.relevanceLabel)}</span>`}
      <span class="comp-price">${usd(c.price_usd)}</span></div>
    <div class="dv-src">${esc(c.sale_date)} (${esc(c.date_precision)}) · ${words(c.venue_class)} · ${words(c.market_side)} · evidence: ${words(c.evidence_status)}${c.fx_method && c.fx_method !== 'reported in USD' ? ` · ${esc(c.fx_method)}` : ''}</div>
    ${own ? '' : `<div>Why selected: ${esc(c.reasons.join('; '))}</div>`}
    ${c.exclusions?.length ? `<div class="dv-src">Limits: ${esc(c.exclusions.join('; '))}</div>` : ''}
    <div class="dv-src">Source: ${src ? `<a href="${src}" rel="noopener nofollow" target="_blank">${title}</a>` : title}${c.calibrationEligible ? '' : ' · not cleared for financial calibration'}</div>
    ${c.notes_public ? `<div class="dv-src">${esc(c.notes_public)}</div>` : ''}
  </li>`;
}

function renderComparables(r) {
  const c = r.comparables;
  const groups = [['Direct comparables (A)', c.direct, 'reported'], ['Strong comparables (B)', c.strong, 'reported'], ['Contextual comparables (C) — market context only', c.context, 'context']]
    .filter(([, l]) => l.length).map(([h, l, k]) => `<div class="dv-label">${kind(k)} ${esc(h)}</div><ul class="dv-comps">${l.map(x => compRow(x)).join('')}</ul>`).join('');
  const own = c.ownHistory.length
    ? `<div class="dv-label">${kind('reported')} Documented sales of this domain</div><ul class="dv-comps">${c.ownHistory.map(x => compRow(x, { own: true })).join('')}</ul>`
    : '';
  const excl = c.excludedRelevant.length
    ? `<p class="dv-src">Related by meaning but excluded from comparison: ${c.excludedRelevant.map(x => `${esc(x.displayDomain)} (${esc(x.exclusions.join('; '))})`).join(' · ')}.</p>`
    : '';
  return `<p><strong>${esc(c.explanation)}</strong></p>
    ${own}
    ${groups || `<p class="dv-empty">${kind('insufficient')} Insufficient comparable sales evidence. No unrelated sale is substituted.</p>`}
    ${excl}
    <p class="dv-src">${esc(c.considered)} approved transactions considered · ${esc(c.weakCount)} weak (class D, never used) · ${esc(c.excludedCount)} excluded (class E). Comparables are ranked by relevance, never by price; equally relevant sales are spread across sale years${c.periodCoverage?.earliest ? ` (shown: ${esc(c.periodCoverage.earliest)} – ${esc(c.periodCoverage.latest)})` : ''}. Individual source provenance has not yet been independently verified for every sales record.</p>`;
}

function repeatSalesHtml(rs) {
  const amt = o => `${esc(o.amount.toLocaleString('en-US'))} ${esc(o.currency)}`;
  const when = o => esc(o.sale_date
    || (o.date_bounds?.lo && o.date_bounds?.hi ? (o.date_bounds.lo === o.date_bounds.hi ? o.date_bounds.lo : `between ${o.date_bounds.lo} and ${o.date_bounds.hi}`)
      : o.date_bounds?.hi ? `on or before ${o.date_bounds.hi}` : o.date_bounds?.lo ? `on or after ${o.date_bounds.lo}` : 'date unknown'));
  const gap = st => (st.elapsed ? (st.elapsed.exact ? `${st.elapsed.min} months` : `${st.elapsed.min}–${st.elapsed.max} months`) : 'interval not established');
  const chains = rs.domains.map(d => `${esc(d.domain)}: ${d.steps.map(st => `${when(st.from)} ${amt(st.from)} → ${when(st.to)} ${amt(st.to)} (${st.status === 'compared'
    ? `${words(st.direction)}, ${esc(gap(st))}${st.caveats.length ? `; ${esc(st.caveats.join(', '))}` : ''}`
    : `not compared: ${esc(st.reasons.join(', '))}`})`).join('; ')}`);
  const open = rs.unresolved.map(u => `${esc(u.domain)} (${esc(u.tx_ids.length)} unlinked sale records, not compared)`);
  return [...chains, ...open].join(' · ') || 'none documented';
}

function renderMarket(r) {
  const m = r.market;
  if (m.state !== 'descriptive') return `<p>${kind('context')} <span class="dv-src">Market-wide observations from the approved evidence; they describe the sample, not this name.</span></p><p>${esc(m.note || 'No approved market evidence is loaded.')}</p>${limitations(m.limitations)}`;
  const d = m.priceDistribution;
  const kv = arr => esc(arr.map(x => `${x.key || x.band}: ${x.n}`).join(' · '));
  return `<p>${esc(m.note)}</p>
    <dl class="dv-dl">
      <dt>Price distribution</dt><dd>median ${usd(d.median)} · interquartile ${usd(d.p25)} – ${usd(d.p75)} · range ${usd(d.min)} – ${usd(d.max)}</dd>
      <dt>Price bands</dt><dd>${kv(m.priceBands)}</dd>
      <dt>Extensions</dt><dd>${kv(m.byExtension)}</dd>
      <dt>Venues</dt><dd>${kv(m.byVenue)}</dd>
      <dt>Market side</dt><dd>${kv(m.byMarketSide)}</dd>
      <dt>Evidence status</dt><dd>${kv(m.byEvidence)}</dd>
      <dt>Periods</dt><dd>${m.periodCoverage.earliest ? `${esc(m.periodCoverage.earliest)} – ${esc(m.periodCoverage.latest)} · ${esc(m.periodCoverage.distinctYears)} distinct sale year(s)` : 'no dated sales'}${m.periodCoverage.undated ? ` · ${esc(m.periodCoverage.undated)} undated` : ''}</dd>
      <dt>Repeat sales</dt><dd>${repeatSalesHtml(m.repeatSales)}</dd>
      <dt>For this name</dt><dd>${esc(m.queryContext.sameExtension)} on the same extension · ${esc(m.queryContext.relatedIndustry)} in a related industry · evidence density ${words(m.queryContext.density)}</dd>
    </dl>
    <p class="dv-src">${esc(m.periodCoverage.note)} ${esc(m.repeatSales.note)}</p>
    <p class="dv-note">${esc(m.selectionBias)}</p>
    <p class="dv-src">${esc(m.wholesaleRetail)} Package ${esc(m.package?.package_id)} v${esc(m.package?.export_version)}.</p>
    ${limitations(m.limitations)}`;
}

function renderBenchmark(r) {
  const b = r.benchmark;
  if (!b || b.state !== 'loaded') return `<p>${kind('context')} <span class="dv-src">No reported-sales benchmark is loaded.</span></p>`;
  const fig = (f, what) => f.state === 'shown'
    ? `${esc(f.n.toLocaleString('en-US'))} reported sales${what ? ` ${esc(what)}` : ''}; average ${usd(f.avg_usd)}; highest ${usd(f.max_usd)}`
    : f.state === 'too_few' ? `fewer than 10 reported sales; no figure shown` : 'no reported sales in this source';
  const ext = b.extension;
  const kws = b.keywords.length
    ? list(b.keywords, k => `<strong>${esc(k.word)}</strong> ${esc(k.placementText)}: ${fig(k)}`)
    : '<p class="dv-note">No word in this name has a keyword benchmark in the snapshot (it covers English dictionary words with at least 10 reported retail sales in one position).</p>';
  const src = safeUrl(b.source_url);
  const terms = safeUrl(b.terms_url);
  return `<p>${kind('context')} <span class="dv-src">${esc(b.note)}</span></p>
    <span class="dv-label">Extension .${esc(ext.extension)}</span>
    <dl class="dv-dl">
      <dt>Retail, all time</dt><dd>${fig(ext.retail)}</dd>
      <dt>Wholesale, all time</dt><dd>${fig(ext.wholesale)}</dd>
      <dt>Past year</dt><dd>${fig(ext.pastYear)} <span class="dv-src">(retail and wholesale together, as published)</span></dd>
    </dl>
    <span class="dv-label">Words in this name (retail sales of USD 100 or more)</span>
    ${kws}
    <p class="dv-src">Source: ${src ? `<a href="${src}" rel="noopener" target="_blank">${esc(b.source)}</a>` : esc(b.source)}, free RetailStats and TLDStats data${terms ? ` (<a href="${terms}" rel="noopener" target="_blank">terms</a>)` : ''}, retrieved ${esc(String(b.retrieved_at).slice(0, 10))}. ${esc(b.attribution)}</p>
    ${limitations(b.limitations)}`;
}

function renderValuation(r) {
  const v = r.valuation;
  const cards = v.dimensions.map(d => `<div class="value-box dv-dim dv-dim-${esc(d.state)}">
      <div class="vb-label">${esc(d.title)}</div><div>${kind(DIM_KIND[d.state] || 'interpretation')}</div>
      <div class="dv-dim-sum">${esc(d.summary)}</div>
      ${d.definition ? `<div class="vb-sub">${esc(d.definition)}</div>` : ''}
      ${d.detail?.dimensions ? list(d.detail.dimensions, x => `${level(x.rating === 'open' ? 'neutral' : x.rating === 'high' ? 'positive' : x.rating === 'low' ? 'negative' : 'neutral', x.rating)} <strong>${esc(x.label)}</strong> <span class="dv-src">${esc(x.basis)}</span>`) : ''}
      ${d.detail?.factors ? list(d.detail.factors, f => `${level(f.effect)} <strong>${esc(f.name)}</strong>: ${esc(f.value)} <span class="dv-src">${esc(f.basis)}</span>`) : ''}
      ${d.reasons?.length ? list(d.reasons, esc) : ''}
      ${d.indicators?.length ? list(d.indicators, i => `${esc(i.indicator)} <span class="dv-src">${esc(i.meaning || '')}</span>`) : ''}
      ${d.possibilities?.length ? list(d.possibilities, p => esc(p.label)) : ''}
      ${d.state === 'estimated' ? `<div class="vb-sub">Method ${esc(d.method)} · ${esc(d.n)} calibration transactions · ${esc(d.basis)}</div>` : ''}
    </div>`).join('');
  return `<div class="estimate-notice disclaimer"><p><strong>${esc(DISCLOSURE.experimental)}</strong></p></div>
    <p class="dv-note">${esc(v.note)}</p>
    ${renderProvisional(v.provisional)}
    <div class="value-grid dv-dims">${cards}</div>
    ${v.provisional?.released && ![v.indicative?.retail, v.indicative?.wholesale, v.indicative?.mixed].some(x => x?.released) ? '' : renderIndicative(v.indicative)}
    ${v.crossTldNote ? `<p class="dv-src">${esc(v.crossTldNote)}</p>` : ''}`;
}

const CONFLICT_TEXT = {
  none_found: 'none found in the indicator lists (not clearance)',
  depends_on_use: 'depends on use: an ordinary word that is also a business name',
  possible: 'possible: contains a distinctive known name',
  high: 'high: matches a distinctive known name',
};

function brandHtml(b) {
  if (!b) return '';
  const ids = b.identities.map(i => {
    const u = i.qid ? safeUrl(`https://www.wikidata.org/wiki/${i.qid}`) : null;
    const name = u ? `<a href="${u}" rel="noopener nofollow" target="_blank">${esc(i.label)}</a>` : esc(i.label);
    return `${name} <span class="dv-src">${esc(i.match === 'exact' ? 'whole name' : `word "${i.key}"`)}${i.sitelinks ? `, articles in ${i.sitelinks} Wikipedia editions` : ''}</span>`;
  });
  return `<div class="dv-label">Brand and trademark indicators</div>
      <dl class="dv-dl">
        <dt>Ordinary meaning</dt><dd>${b.ordinaryMeaning ? 'Yes: the name reads as ordinary words' : 'No ordinary dictionary meaning found'}</dd>
        <dt>Known commercial identity</dt><dd>${ids.length ? ids.join('; ') : (b.curatedMark ? 'Listed as a widely known mark' : (b.identityList.status === 'available' ? 'None found in the indicator lists' : 'None found in the curated list (the wider identity list is unavailable)'))}</dd>
        <dt>Distinctive mark</dt><dd>${b.distinctive ? esc(b.distinctive.reason) : 'Not indicated'}</dd>
        <dt>Potential conflict</dt><dd>${esc(CONFLICT_TEXT[b.conflict.level] || b.conflict.level)}</dd>
        <dt>Documented trademark information</dt><dd>${esc(b.documented.text)}</dd>
      </dl>
      <p class="dv-src">${esc(b.identityList.text)}</p>
      <p class="dv-src">${esc(b.disclaimer)} Sources: ${esc(b.sources.join('; '))}.</p>`;
}

function renderLiquidityRisk(r) {
  const l = r.liquidity, k = r.risk;
  const links = k.searchLinks.map(s => { const u = safeUrl(s.url); return u ? `<a href="${u}" rel="noopener nofollow" target="_blank">${esc(s.name)}</a>` : esc(s.name); }).join(' · ');
  return `<div class="dv-grid2"><div>
      <div class="dv-label">${kind('interpretation')} Liquidity indicators</div><div class="dv-big">${words(l.level)}</div>
      ${list(l.factors, f => `${level(f.level)} ${esc(f.name)} <span class="dv-src">${esc(f.basis)}</span>`)}
      <p class="dv-src">${esc(l.evidenceNote || '')} ${esc(l.rule)}</p>
      <div class="dv-label">Value–Liquidity Matrix</div><p><strong>${esc(l.matrix.cell)}</strong></p><p class="dv-src">${esc(l.matrix.explanation)}</p>
    </div><div>
      <div class="dv-label">${kind('interpretation')} Risk indicators (automated)</div>
      ${k.items.length ? list(k.items, i => `${level(i.level)} <strong>${esc(i.finding)}</strong> <span class="dv-src">${esc(i.basis)}${i.note ? ' — ' + esc(i.note) : ''}</span>`) : '<p>No automated risk indicator was triggered.</p>'}
      ${brandHtml(k.brand)}
      <p class="dv-src">Search trademark registers yourself: ${links}</p>
      ${limitations(k.limitations)}
    </div></div>`;
}

function renderDevelopment(r) {
  const d = r.development;
  return `<p><strong>Development stage:</strong> ${esc(d.stageLabel)}</p>
    ${d.evidence?.length ? factList(d.evidence) : ''}
    ${d.possibilities.length ? `<div class="dv-label">${kind('interpretation')} Defensible development paths (concepts, not realised value)</div>${list(d.possibilities, p => `<strong>${esc(p.label)}</strong>${p.support === 'weak' ? ' (weak indication)' : ''} <span class="dv-src">${esc(p.rationale)}</span>`)}` : '<p>No clear development path follows from the name\'s meaning.</p>'}
    ${d.rightsNote ? `<p class="dv-src">${esc(d.rightsNote)}</p>` : ''}
    ${limitations(d.limitations)}`;
}

function renderConfidence(r) {
  const t = r.trace;
  const conf = r.confidence.map(c => `<tr><td>${esc(c.component)}</td><td>${level(c.level)}</td><td class="dv-src">${esc(c.basis)}</td></tr>`).join('');
  return `<p class="dv-note">Confidence is reported separately from value. Each line says how well supported one part of the analysis is.</p>
    <div class="table-scroll"><table class="ref-table dv-table"><thead><tr><th>Component</th><th>Confidence</th><th>Basis</th></tr></thead><tbody>${conf}</tbody></table></div>
    <details class="dv-trace"><summary>Full trace: facts, calculations, assumptions, interpretations</summary>
      <div class="dv-label">${kind('fact')} Observed facts</div>${factList(t.facts)}
      <div class="dv-label">Calculated characteristics</div>${list(t.calculated, c => `${esc(c.item)} <span class="dv-src">${esc(c.method)}</span>`)}
      ${t.evidence.length ? `<div class="dv-label">${kind('reported')} Documented evidence</div>${list(t.evidence, e => `${esc(e.item)} <span class="dv-src">${esc(e.source)}</span>`)}` : ''}
      <div class="dv-label">Explicit assumptions</div>${list(t.assumptions, esc)}
      ${t.interpretations.length ? `<div class="dv-label">${kind('interpretation')} Reasoned interpretations</div>${list(t.interpretations, esc)}` : ''}
      <div class="dv-label">${kind('unknown')} Known limitations</div>${list(t.limitations, esc)}
    </details>
    <p class="dv-src">SOHADOT DIVE ${esc(r.version)} · PSL ${esc(r.dataVersions.psl)} · lexicon ${esc(r.dataVersions.lexicon)} · evidence ${esc(r.dataVersions.evidence)} · calibration ${esc(r.dataVersions.calibration)} · ${esc(r.generatedAt)}</p>`;
}


// ---------- Concise overview (default view) ----------
// What a reader needs first, on a phone: value status, what the name is, four registration
// fields, extension statuses, relevant historical examples and practical opportunities.
// Everything else stays in the advanced analysis below, unchanged.

const yearOf = c => c.year || (c.sale_date ? String(c.sale_date).slice(0, 4) : null);
const ov = (title, body, k = null) => `<div class="dv-ov-block"><h3 class="dv-ov-h">${esc(title)}${k ? ` ${kind(k)}` : ''}</h3>${body}</div>`;

// The indicative value stays a reported state until its release gate opens; no figure is
// rendered while it is withheld.
function indicativeLine(ind) {
  if (!ind?.retail) return 'Not applicable';
  const sides = [ind.retail, ind.wholesale, ind.mixed].filter(Boolean);
  const shown = sides.find(x => x.released);
  if (shown) return `About $${shown.central.toLocaleString('en-US')} (range $${shown.low.toLocaleString('en-US')} – $${shown.high.toLocaleString('en-US')}), ${shown.marketLabel}; an indicative value, not an offer, a certified valuation or a guaranteed price`;
  if (sides.some(x => x.state === 'withheld')) return 'Not released: the method has not yet passed independent validation.';
  return 'Not available yet: no cleared price distribution exists for names like this one.';
}

const saleSource = x => { const u = safeUrl(x.source_url); const name = esc(x.source || 'Source'); return u ? `<a href="${u}" rel="noopener nofollow" target="_blank">${name}</a>` : name; };
const saleLine = x => `<strong>${esc(x.domain)}</strong> · ${esc(x.amount)} ${esc(x.currency)} · ${esc(x.date || 'date unknown')} · ${esc(x.date_precision || 'date precision unspecified')} · ${esc(x.venue || 'venue not stated')} · ${saleSource(x)}${x.evidence ? ' · ' + esc(x.evidence) : ''}`;
// Documented past sales: facts shown as reported, separate from any estimate.
function renderSaleHistory(history) {
  if (!history?.exactDomain?.length && !history?.sameLabelOtherExtensions?.length) return '';
  return `${history.exactDomain?.length ? '<h4>Historical sales of this exact domain</h4>' + list(history.exactDomain, saleLine) : ''}
    ${history.sameLabelOtherExtensions?.length ? '<h4>Same label on other extensions (different assets)</h4>' + list(history.sameLabelOtherExtensions, saleLine) : ''}
    ${history.note ? `<p class="dv-src">${esc(history.note)}</p>` : ''}`;
}

// Similar sales: facts with the reason each was matched; never used to compute the estimate.
function renderSimilarSales(similar) {
  if (!similar?.length) return '';
  return '<h4>Similar completed sales (shown for context, not used in the estimate)</h4>'
    + list(similar, x => `<strong>${esc(x.domain)}</strong> · ${esc(x.price_usd)} ${esc(x.currency || 'USD')} · ${esc(x.event_date || 'date unknown')} · ${saleSource(x)} <span class="dv-src">matched on: ${esc(x.match)}</span>`);
}

function renderIndicativeEvidence(r) {
  if (!r.released) return '';
  const source = x => { const u = safeUrl(x.source_url); const name = esc(x.source || 'Source'); return u ? `<a href="${u}" rel="noopener nofollow" target="_blank">${name}</a>` : name; };
  const history = r.saleHistory;
  return `
    ${r.evidenceLevel ? `<p class="dv-src">Basis: ${esc(r.evidenceLevel.label)} · ${esc(r.evidenceLevel.scope)}</p>` : ''}
    ${r.uncertainty?.statement ? `<p class="dv-src">${esc(r.uncertainty.statement)}</p>` : ''}
    ${r.anchor ? `<p class="dv-src">Reference: ${source(r.anchor)} · ${esc(r.anchor.period || 'period unspecified')}</p>` : ''}
    ${renderSaleHistory(history)}
    ${renderSimilarSales(r.similarSales)}
    ${r.divergence ? `<p class="dv-src">${esc(r.divergence)}</p>` : ''}
    ${r.sensitivity ? `<p class="dv-src">Profile sensitivity: ${esc(r.sensitivity.oneLevelLower ?? 'not applicable')} / ${esc(r.sensitivity.oneLevelHigher ?? 'not applicable')} USD (one level lower / higher).</p>` : ''}`;
}

// Provisional model estimate: the conditional sale-price indication, with its basis, assumptions,
// sensitivity and likelihood-of-sale label. Documented past sales and similar sales are shown
// beside it as facts and are never inputs.
export function provisionalLine(p) {
  if (!p) return null;
  if (p.released && p.priceClass === 'weak_string') return `< ${usd(p.upperBound)} if it sells`;
  if (p.released) return `About ${usd(p.central)} if it sells (model range ${usd(p.low)} – ${usd(p.high)})`;
  if (p.state === 'abstained' || p.state === 'not_applicable') return p.reason;
  return null;
}
export function renderProvisional(p) {
  if (!p || (!p.released && p.state !== 'abstained')) return '';
  if (!p.released) return `<div class="value-box dv-dim dv-dim-provisional"><div class="vb-label">Provisional model estimate</div><div>${kind('insufficient')}</div>
      <div class="dv-dim-sum">${esc(p.reason)}</div>${renderSaleHistory(p.saleHistory)}${renderSimilarSales(p.similarSales)}</div>`;
  const ref = p.reference || {};
  const u = safeUrl(ref.source_url);
  return `<div class="value-box dv-dim dv-dim-provisional">
      <div class="vb-label">Provisional indicative sale price</div><div>${kind('interpretation')}</div>
      <div class="dv-dim-sum dv-prov-value">${esc(provisionalLine(p))}</div>
      <div class="vb-sub">${esc(p.label)}. ${esc(p.conditional)}</div>
      ${p.classification ? `<p class="dv-src"><strong>Weak-string class:</strong> ${esc(p.classification.reasons.join('; '))}. ${esc(p.classification.basis)}</p>` : ''}
      <p><strong>Likelihood of sale (unvalidated qualitative signal):</strong> ${level(p.likelihoodOfSale.level === 'higher' ? 'positive' : p.likelihoodOfSale.level === 'moderate' ? 'neutral' : 'negative', p.likelihoodOfSale.level)} ${esc(p.likelihoodOfSale.statement)} <span class="dv-src">${esc(p.likelihoodOfSale.note)}</span></p>
      ${renderSaleHistory(p.saleHistory)}
      ${p.divergence ? `<p class="dv-src">${esc(p.divergence)}</p>` : ''}
      ${renderSimilarSales(p.similarSales)}
      <details class="dv-prov-detail"><summary>How this estimate was formed</summary>
        ${p.scale ? `<p class="dv-src">${esc(p.scale.statement)}</p>` : ''}
        <p class="dv-src">Scale reference (verified page): ${u ? `<a href="${u}" rel="noopener nofollow" target="_blank">${esc(ref.source)}</a>` : esc(ref.source)} · ${esc(ref.period)} · ${esc(ref.statistic)} · ${esc(ref.license)}${ref.release_tag ? ` · release ${esc(ref.release_tag)}` : ''}. Used in this scenario as an upper-tail reference only.</p>
        <p class="dv-src">Licence attribution (as required by the source): ${esc(ref.attribution)}</p>
        ${list(p.factors, f => `<strong>${esc(f.label)}</strong>: ${esc(f.rating)} × ${esc(f.multiplier)} <span class="dv-src">${esc(f.basis || '')}</span>`)}
        <p class="dv-src">${esc(p.sensitivity.statement)}${p.sensitivity.factors.map(s => ` ${esc(s.characteristic)} one level lower / higher: ${esc(s.oneLevelLower === null ? 'not applicable' : usd(s.oneLevelLower))} / ${esc(s.oneLevelHigher === null ? 'not applicable' : usd(s.oneLevelHigher))}.`).join('')}</p>
        <p class="dv-src">The model range is a spread of assumed outcomes for names with these characteristics; the scale scenarios show other assumptions. Neither is an observed percentile or a confidence interval.</p>
        ${p.missingSignals.length ? `<p class="dv-src">Not assessed (neutral assumption, wider range): ${esc(p.missingSignals.join(', '))}.</p>` : ''}
        ${list(p.assumptions, esc)}${list(p.limitations, esc)}
        <p class="dv-src">Model ${esc(p.modelVersion)} · release status ${esc(p.releaseStatus)} (not validated).</p>
      </details>
    </div>`;
}

export function renderIndicative(ind) {
  if (!ind) return '';
  const r = [ind.retail, ind.wholesale, ind.mixed].find(x => x?.released) || ind.retail;
  return `<div class="value-box dv-dim dv-dim-indicative">
      <div class="vb-label">Indicative value (prototype)</div><div>${kind(r.released ? 'interpretation' : 'insufficient')}</div>
      <div class="dv-dim-sum">${esc(indicativeLine(ind))}</div>
      <div class="vb-sub">${esc(ind.gate)}</div>
      ${r.reason ? `<p class="dv-src">${esc(r.reason)}</p>` : ''}
      ${!r.released && r.remediation?.length ? `<p class="dv-src"><strong>What is needed:</strong></p>${list(r.remediation, esc)}` : ''}
      ${renderIndicativeEvidence(r)}
      ${!r.released ? renderSaleHistory(r.saleHistory) + renderSimilarSales(r.similarSales) : ''}
      ${r.released ? `${list(r.assumptions, esc)}${list(r.limitations, esc)}${list(r.contextSignals || [], c => `<strong>${esc(c.signal)}</strong>: ${esc(c.observation)} <span class="dv-src">${esc(c.couldIndicate)} ${esc(c.why)}</span>`)}` : ''}
    </div>`;
}

function overviewValue(r) {
  const dims = Object.fromEntries(r.valuation.dimensions.map(d => [d.id, d]));
  const retail = dims.retail, wholesale = dims.wholesale;
  const priced = [retail, wholesale].find(d => d?.state === 'estimated');
  const prov = r.valuation.provisional;
  const price = priced
    ? `<p class="dv-ov-value">${esc(priced.summary)}</p><p class="dv-src">${esc(priced.title)} · method ${esc(priced.method)} · ${esc(priced.n)} calibration transactions</p>`
    : prov?.released
      ? `<p class="dv-ov-value">${esc(provisionalLine(prov))}</p><p class="dv-src">${esc(prov.label)}. Likelihood of sale (unvalidated qualitative signal): ${words(prov.likelihoodOfSale.level)}.</p>${renderSaleHistory(prov.saleHistory)}${prov.divergence ? `<p class="dv-src">${esc(prov.divergence)}</p>` : ''}`
    : prov?.state === 'abstained'
      ? `<p class="dv-ov-value">${kind('insufficient')} No price figure is stated</p><p class="dv-src">${esc(prov.reason)}</p>`
    : `<p class="dv-ov-value">${kind('insufficient')} No price figure is stated</p><p class="dv-src">Validated sales evidence for this kind of name is not yet sufficient, so no figure is shown rather than an unsupported one.</p>`;
  return ov('Value', `${price}
    <dl class="dv-dl dv-ov-dl">
      ${prov?.released ? '' : `<dt>Indicative value</dt><dd>${esc(indicativeLine(r.valuation.indicative))}</dd>`}
      <dt>Intrinsic profile</dt><dd>${esc(dims.intrinsic?.summary || '—')}</dd>
      <dt>Development potential</dt><dd>${esc(dims.development?.summary || '—')}</dd>
      <dt>Liquidity</dt><dd>${words(r.liquidity.level)}</dd>
    </dl>`);
}

// How the name was read in context: the ranked reading, and any dictionary sense set aside.
// These are interpretations, labelled as such.
function readingLine(lx) {
  const amb = lx.ambiguity || {};
  const out = [];
  if (amb.resolvedBy) out.push(`Most likely reading “${esc(amb.readings[0])}”; also possible, ranked lower: ${amb.readings.slice(1).map(x => `“${esc(x)}”`).join(', ')}.`);
  else if (amb.ambiguous) out.push(`Also readable as ${amb.readings.slice(1).map(x => `“${esc(x)}”`).join(', ')}.`);
  const aside = (lx.context || []).filter(c => c.setAside).map(c => `${esc(c.setAside)} (${esc(c.basis)})`);
  if (aside.length) out.push(`Set aside in context: ${aside.join('; ')}.`);
  return out.length ? `<p class="dv-src">${level('interpretation', 'Interpretation')} ${out.join(' ')}</p>` : '';
}

function overviewName(r) {
  const lx = r.lexical, sm = r.semantic, id = r.identity;
  const parts = lx.segments.map(x => esc(x.text)).join(' + ');
  const meanings = (sm.meanings || []).slice(0, 4).map(m => `<li><strong>${esc(m.word)}</strong>: ${esc(m.gloss)} <span class="dv-src">${esc(m.source)}</span></li>`).join('');
  const brand = r.risk.brand;
  const brandLine = brand && ['high', 'possible'].includes(brand.conflict?.level)
    ? `<p class="dv-ov-warn">${level(brand.conflict.level === 'high' ? 'high' : 'caution', 'Brand indicator')} ${esc(brand.items?.[0]?.finding || brand.conflict.basis)} <span class="dv-src">automated indicator, not a legal finding</span></p>` : '';
  // The split into parts and the related fields are the engine's reading (interpretation); the
  // dictionary and list entries quoted for each part are recorded facts. Each line says which.
  return ov('What the name is', `<p>${kind('interpretation')} ${words(lx.status)}${parts && lx.segments.length > 1 ? `: ${parts}` : ''} · .${esc(id.suffixUnicode)} <span class="dv-src">${esc(sm.extensionFit?.reason || '')}</span></p>
    ${meanings ? `<div class="dv-label">${kind('fact')} Recorded meanings of each part</div><ul class="dv-list dv-ov-list">${meanings}</ul>` : '<p class="dv-src">No dictionary meaning is recorded for this name; that does not mean it has no meaning or value.</p>'}
    ${readingLine(lx)}
    ${sm.industries?.length ? `<p>${kind('interpretation')} Related fields: ${esc(sm.industries.slice(0, 3).map(i => i.label).join(', '))} <span class="dv-src">plausible relevance, not demand</span></p>` : ''}
    ${brandLine}`);
}

// GM-specified default: first-ever registration (only if established), current registration
// start, expiry and registrar (only when registered). Everything else is in the details.
function overviewRegistration(r) {
  const reg = r.registration;
  if (!reg || reg.state === 'not_requested') return ov('Registration', `<p class="dv-src">Registry facts are fetched only when you ask.</p>`);
  const rows = [];
  const first = r.history?.firstRegistration;
  if (reg.state === 'registered') {
    // The first-ever registration is always listed, and stated as unknown unless established:
    // the current registration date is not the first-ever registration.
    rows.push(['First-ever registration', first?.established ? esc(first.date) : 'not established (the current registration date below is not the first-ever registration)']);
    rows.push(['Current registration since', reg.created ? esc(reg.created.slice(0, 10)) : 'not published']);
    rows.push(['Expires', reg.expires ? esc(reg.expires.slice(0, 10)) : 'not published']);
    rows.push(['Registrar', esc(reg.registrar?.name || 'not published')]);
  }
  const state = `<p>${regLabel(reg.state)} <span class="dv-src">${esc(REG_STATES[reg.state]?.[1] || reg.message || '')}</span></p>`;
  const sales = (r.comparables.ownHistory || []).map(c => `${esc(c.displayDomain)} sold ${esc(yearOf(c) || 'date unknown')} for ${esc(c.price_original || usd(c.price_usd))} (${words(c.evidence_status === 'VERIFIED' ? 'verified sale' : 'reported sale')})`);
  return ov('Registration', `${state}${rows.length ? `<dl class="dv-dl dv-ov-dl">${rows.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${v}</dd>`).join('')}</dl>` : ''}
    ${sales.length ? `<p class="dv-src">Documented history: ${sales.join('; ')}. A sale shows the name existed then; it is not proof of the first registration.</p>` : ''}
    ${r.history?.archive ? `<p class="dv-src">Earliest web capture: ${r.history.archive.url ? `<a href="${safeUrl(r.history.archive.url)}" rel="noopener nofollow" target="_blank">${esc(r.history.archive.date)}</a>` : esc(r.history.archive.date)} (Internet Archive). It shows the name was in use then, not when it was first registered.</p>` : ''}`, reg.state === 'registered' ? 'fact' : null);
}

function overviewExtensions(r) {
  const ct = r.crossTld;
  // After a full discovery, the overview leads with the names registered on other extensions.
  if (r.discovery?.coverage) {
    const names = xs => `<span class="dv-ov-ext">${xs.slice(0, 24).map(x => esc(x.domain)).join(', ')}${xs.length > 24 ? ', …' : ''}</span>`;
    const conf = r.discovery.results.filter(x => x.group === 'confirmed');
    const dns = r.discovery.results.filter(x => x.group === 'dns_evidence');
    const body = conf.length || dns.length
      ? `${conf.length ? `<p>Registered (registry record): ${names(conf)}</p>` : ''}${dns.length ? `<p>Delegated in DNS, not confirmed by a registry: ${names(dns)}</p>` : ''}`
      : '<p>Not found registered on any other checked extension.</p>';
    return ov('Other extensions', `${body}<p class="dv-src">${esc(r.discovery.coverage.statement)} A missing record is not proof of availability.</p>`, 'fact');
  }
  if (!ct) return '';
  // Grouped by registry answer, so each explanation appears once.
  const groups = new Map();
  for (const x of ct.results) {
    if (!groups.has(x.registration.state)) groups.set(x.registration.state, []);
    groups.get(x.registration.state).push(x);
  }
  const order = Object.keys(REG_STATES);
  const items = [...groups].sort((a, b) => order.indexOf(a[0]) - order.indexOf(b[0])).map(([st, xs]) =>
    `<li>${regLabel(st)} <span class="dv-ov-ext">${xs.map(x => esc(extName(r, x))).join(', ')}</span> <span class="dv-src">${esc(REG_STATES[st]?.[1] || '')}</span></li>`).join('');
  return ov('Other extensions', `<ul class="dv-list dv-ov-exts">${items}</ul><p class="dv-src">${esc(ct.summary.statement)}</p>`);
}

function overviewExamples(r) {
  const c = r.comparables;
  const rows = [...c.direct, ...c.strong, ...c.context].slice(0, 5);
  if (!rows.length) return ov('Historical examples', `<p>${kind('insufficient')} No relevant sale in the approved evidence. Unrelated sales are not substituted.</p>`);
  const li = rows.map(x => {
    const src = safeUrl(x.source_reference?.url), title = esc(x.source_reference?.title || 'source');
    return `<li><strong>${esc(x.displayDomain)}</strong> · ${esc(x.price_original || usd(x.price_usd))} · ${esc(yearOf(x) || 'year unknown')} · ${src ? `<a href="${src}" rel="noopener nofollow" target="_blank">${title}</a>` : title}
      <div class="dv-src">${esc(x.relevanceLabel)} (class ${esc(x.relevance)})${x.relevance === 'C' ? ', market context only' : ''}: ${esc(x.reasons.slice(0, 2).join('; '))}</div></li>`;
  }).join('');
  return ov('Historical examples', `<ul class="dv-list dv-ov-list">${li}</ul><p class="dv-src">Reported sales of other names, chosen for relevance, never price. Not every report has been independently verified.</p>`, 'reported');
}

function overviewOpportunities(r) {
  const c = r.commercial, d = r.development;
  const items = [
    ...c.useCases.slice(0, 2).map(u => `${esc(u.useCase)}${u.tentative ? ' (tentative)' : ''}`),
    ...d.possibilities.slice(0, 2).map(p => `${esc(p.label)}${p.support === 'weak' ? ' (weak indication)' : ''} <span class="dv-src">${esc(p.rationale)}</span>`),
  ];
  const buyers = c.buyers.slice(0, 3).map(b => esc(b.category));
  return ov('Opportunities', `${items.length ? `<ul class="dv-list dv-ov-list">${items.map(i => `<li>${i}</li>`).join('')}</ul>` : '<p>No clear use follows from the name\'s meaning alone.</p>'}
    ${buyers.length ? `<p class="dv-src">Possible buyer types (not identified buyers): ${buyers.join('; ')}</p>` : ''}
    ${d.rightsNote ? `<p class="dv-src">${esc(d.rightsNote)}</p>` : ''}`, 'interpretation');
}

function renderOverview(r) {
  return [overviewValue(r), overviewName(r), overviewRegistration(r), overviewExtensions(r), overviewExamples(r), overviewOpportunities(r)].join('');
}

function lookupControls(exts) {
  const boxes = exts.map(p => {
    const why = p.reasons.filter(r => r.kind !== 'default').map(r => r.text).join('; ');
    return `<label class="dv-chip"${why ? ` title="${esc(why)}"` : ''}><input type="checkbox" value="${esc(p.extension)}" checked> .${esc(p.extension)}${why ? ` <span class="dv-src">${esc(why)}</span>` : ''}</label>`;
  }).join('');
  return `<div class="dv-lookup">
    <p class="dv-note">${esc(DISCLOSURE.lookup)}</p>
    <fieldset class="dv-exts"><legend>Other extensions to check</legend>${boxes}</fieldset>
    <button class="val-btn" type="button" id="dvLookupBtn">Check registry records</button>
    <div class="dv-progress" id="dvLookupProgress" aria-live="polite"></div>
  </div>`;
}

export async function renderReport(r, exts = []) {
  const card = $('resultCard');
  if (!r.ok) {
    card.innerHTML = '';
    card.classList.remove('show');
    showError(r.identity.error?.message || `This input cannot be analysed (${words(r.identity.status)}).`);
    return;
  }
  card.innerHTML = `
    <div class="result-domain"><div class="result-name">${esc(r.identity.labelUnicode)}<span class="tld-part">.${esc(r.identity.suffixUnicode)}</span></div></div>
    ${r.identity.status !== 'valid' && r.identity.notes?.length ? `<div class="disclaimer dv-status">${list(r.identity.notes, esc)}</div>` : ''}
    <p class="dv-summary">${esc(r.summary)}</p>
    <div class="dv-overview" id="dvOverview">${renderOverview(r)}</div>
    ${r.registration?.state === 'not_requested' ? lookupControls(exts) : ''}
    <details class="dv-advanced" id="dvAdvanced">
      <summary>Advanced analysis: full evidence, methodology and limitations</summary>
      ${kindLegend()}
      ${section('identity', 'Domain identity', 'Identity and normalisation', renderIdentity(r), { open: false })}
      ${section('lexical', 'Lexical & semantic', 'What the name is', renderLexical(r), { open: false })}
      ${section('registration', 'Registration intelligence', 'Registration details', `<div id="dvRegBody">${renderRegistration(r)}</div>`, { open: false })}
      ${section('crosstld', 'Cross-TLD intelligence', 'The same name on other extensions', `<div id="dvDiscover">${renderDiscovery(r)}</div><div id="dvCrossBody">${renderCrossTld(r)}</div>`, { open: false })}
      ${section('commercial', 'Commercial positioning', 'Who could use it, and how', renderCommercial(r), { open: false })}
      ${section('comparables', 'Comparable intelligence', 'Relevant transactions', renderComparables(r), { open: false })}
      ${section('market', 'Market evidence', 'Approved market evidence', renderMarket(r), { open: false })}
      ${r.benchmark?.state === 'loaded' ? section('benchmark', 'Reported-sales benchmark', 'What reported sales of similar segments look like', renderBenchmark(r), { open: false }) : ''}
      ${section('valuation', 'Multidimensional valuation', 'Six separate dimensions of value', renderValuation(r), { open: false })}
      ${section('liquidity', 'Liquidity & risk', 'Ease of sale and risk indicators', renderLiquidityRisk(r), { open: false })}
      ${section('development', 'Development', 'What it could become', renderDevelopment(r), { open: false })}
      ${section('confidence', 'Confidence & limitations', 'How well supported each conclusion is', renderConfidence(r), { open: false })}
    </details>
    <p class="dv-src dv-experimental">${esc(DISCLOSURE.experimental)}</p>`;
  card.classList.add('show');
  $('dvLookupBtn')?.addEventListener('click', runLookups);
  wireDiscovery();
}

// ---------- Exact-label discovery on the listed extensions ----------

const DISCOVERY_GROUPS = [
  ['confirmed', 'Registered (registry record)', 'The registry\'s RDAP service returned a record for this exact name.'],
  ['dns_evidence', 'Delegated in DNS (not registry-confirmed)', 'No registry record could be read. The name is delegated in DNS, which indicates a registration, but no registry confirmed it.'],
  ['no_record', 'No registry record', 'The registry returned no record. This is not proof of availability: names can be reserved, blocked, premium or restricted.'],
  ['dns_absent', 'No DNS delegation', 'Only DNS could be checked and the name is not delegated. Registered names can exist without DNS, so this says nothing about availability.'],
  ['not_registrable', 'Not registrable', 'Reserved by Internet standards.'],
  ['unknown', 'Could not be determined', 'No public registry service, a rate limit or a failed request. Nothing is inferred.'],
];
let discoveryCtrl = null;

function renderDiscovery(r, state = null) {
  if (!r?.ok) return '';
  const d = state || r.discovery;
  const intro = `<p class="method-text">${kind('fact')} Which other extensions hold exactly “${esc(r.identity.label)}”, whatever its meaning. This asks every top-level extension in the ICANN section of the Public Suffix List snapshot and the common co/com/net/org country suffixes (not every possible registration suffix), in batches, from your browser. Registries limit how fast they may be asked, so a full check takes several minutes; registered names appear as they are found, and you can stop at any time.</p>`;
  const controls = `<div class="dv-actions"><button type="button" class="val-btn" id="dvDiscoverBtn"${d?.running ? ' disabled' : ''}>${d ? 'Check all listed extensions again' : 'Check all listed extensions'}</button>${d?.running ? '<button type="button" class="val-btn dv-secondary" id="dvDiscoverStop">Stop</button>' : ''}<span class="dv-src" id="dvDiscoverProgress" aria-live="polite">${d?.running ? `Checked ${esc(d.checked)} of ${esc(d.total)}…` : ''}</span></div>`;
  if (!d || (d.running && !d.results?.length)) return intro + controls;
  const results = d.results || [];
  const groups = DISCOVERY_GROUPS.map(([g, title, note]) => {
    const rows = results.filter(x => x.group === g);
    if (!rows.length) return '';
    const shown = g === 'confirmed' || g === 'dns_evidence'
      ? `<ul class="dv-list dv-ov-exts">${rows.map(x => `<li><strong>${esc(x.domain)}</strong>${x.created ? ` <span class="dv-src">record created ${esc(x.created.slice(0, 10))}</span>` : ''}${x.registrar ? ` <span class="dv-src">· ${esc(x.registrar)}</span>` : ''}</li>`).join('')}</ul>`
      : `<details class="dv-ov-more"><summary>${esc(rows.length)} extension(s)</summary><p class="dv-ov-ext">${rows.map(x => esc('.' + x.suffix)).join(', ')}</p></details>`;
    return `<div class="dv-label">${esc(title)} · ${esc(rows.length)}</div>${shown}<p class="dv-src">${esc(note)}</p>`;
  }).join('');
  const cov = d.coverage;
  return intro + controls + (cov ? `<p><strong>${esc(cov.statement)}</strong></p>` : '') + groups
    + (cov ? `<p class="dv-src">Sources: ${esc(d.inventory?.sources?.suffixes || '')}; ${esc(d.inventory?.sources?.rdap || '')}; Cloudflare DNS over HTTPS where no registry service exists. ${cov.limits.map(esc).join(' ')}</p>` : '');
}

function wireDiscovery() {
  $('dvDiscoverBtn')?.addEventListener('click', runDiscovery);
  $('dvDiscoverStop')?.addEventListener('click', () => discoveryCtrl?.abort());
}

async function runDiscovery() {
  if (!current?.ok) return;
  const report = current;
  discoveryCtrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const live = { running: true, checked: 0, total: 0, results: [] };
  const paint = () => { $('dvDiscover').innerHTML = renderDiscovery(report, live); wireDiscovery(); };
  paint();
  let lastPaint = 0;
  try {
    const eng = await getEngine();
    const out = await eng.discover(report, {
      signal: discoveryCtrl?.signal,
      onProgress: ({ checked, total, row }) => {
        live.checked = checked; live.total = total; live.results.push(row);
        const p = $('dvDiscoverProgress');
        if (p) p.textContent = `Checked ${checked} of ${total}…`;
        // Registered names are shown as they arrive; the full list is redrawn at most every 2 s.
        if (row.group === 'confirmed' || row.group === 'dns_evidence' || Date.now() - lastPaint > 2000) { lastPaint = Date.now(); paint(); }
      },
    });
    if (current !== report) return; // a new name was analysed meanwhile
    current = { ...current, discovery: { ...out, running: false } };
    $('dvDiscover').innerHTML = renderDiscovery(current);
    wireDiscovery();
    $('dvOverview').innerHTML = renderOverview(current);
  } catch (err) {
    const p = $('dvDiscoverProgress');
    if (p) p.textContent = `The check stopped: ${err?.message || err}. Nothing was inferred from the failure.`;
  }
}

function showError(msg) { const e = $('errorMsg'); e.textContent = msg; e.style.display = 'block'; }
function clearError() { const e = $('errorMsg'); e.textContent = ''; e.style.display = 'none'; }
function setLoading(on) { $('loadingCard').style.display = on ? 'block' : 'none'; $('valBtn').disabled = on; }

async function getEngine() {
  if (!engine) engine = await createEngine(browserFetchJson('/'));
  return engine;
}

export async function evaluate(raw) {
  clearError();
  const value = String(raw || '').trim();
  if (!value) { showError('Enter a domain name, for example lumen.com.'); return; }
  setLoading(true);
  try {
    const eng = await getEngine();
    current = await eng.analyze(value);
    const exts = current.ok ? await extensionPlan(current.identity, current.semantic, eng.data, null, current.lexical) : [];
    await renderReport(current, exts);
    // The page address is deliberately not changed: names stay out of URLs
    // that site analytics record.
    if (current.ok) $('resultCard').scrollIntoView({ behavior: 'smooth', block: 'start' });
  } catch (err) {
    showError(`The engine could not complete the analysis: ${err?.message || err}`);
  } finally {
    setLoading(false);
  }
}

async function runLookups() {
  if (!current?.ok) return;
  const btn = $('dvLookupBtn'), prog = $('dvLookupProgress');
  const selected = [...document.querySelectorAll('.dv-exts input:checked')].map(i => i.value);
  btn.disabled = true;
  prog.textContent = 'Asking the registry…';
  let done = 0;
  try {
    const eng = await getEngine();
    const cfg = await eng.data.config().catch(() => null);
    const next = await eng.lookups(current, {
      extensions: selected, crossTld: selected.length > 0,
      usageEndpoint: cfg?.usage_probe_endpoint || null,
      onProgress: p => { if (p.stage === 'crossTld') prog.textContent = `Checked ${++done} of ${selected.length} extensions…`; },
    });
    current = next;
    $('dvOverview').innerHTML = renderOverview(next);
    $('dvRegBody').innerHTML = renderRegistration(next);
    $('dvCrossBody').innerHTML = renderCrossTld(next);
    // Modules that depend on lookups (commercial, development, valuation, liquidity, risk, confidence) are re-rendered.
    for (const [id, fn] of [['commercial', renderCommercial], ['valuation', renderValuation], ['liquidity', renderLiquidityRisk], ['development', renderDevelopment], ['confidence', renderConfidence]]) {
      const body = document.querySelector(`#dv-${id} .dv-body`);
      if (body) body.innerHTML = fn(next);
    }
    document.querySelector('.dv-summary').textContent = next.summary;
    document.querySelector('.dv-lookup')?.remove();
  } catch (err) {
    prog.textContent = `Lookups failed: ${err?.message || err}. Nothing was inferred from the failure.`;
    btn.disabled = false;
  }
}

// ---------- Portfolio ----------

let portfolioResult = null;

function download(name, text, type) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = Object.assign(document.createElement('a'), { href: url, download: name });
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function renderPortfolio(p) {
  const dist = (title, arr) => `<div><div class="dv-label">${esc(title)}</div>${list(arr.slice(0, 8), x => `${words(x.key)} <span class="dv-src">${esc(x.n)}</span>`)}</div>`;
  const rows = p.rows.map(r => `<tr><td>${esc(r.domain)}</td><td>${words(r.lexical)}</td><td>${esc(r.industries.join(', ') || '—')}</td><td>${words(r.intrinsic)}</td><td>${words(r.liquidity)}</td><td>${words(r.comparables)}</td><td>${esc(r.risks.join('; ') || '—')}</td><td>${esc(r.priority)}</td></tr>`).join('');
  return `<p class="dv-note">${esc(p.privacy)}</p>
    <p>${esc(p.total)} names analysed${p.invalid.length ? ` · ${esc(p.invalid.length)} could not be analysed` : ''}${p.duplicates ? ` · ${esc(p.duplicates)} duplicates ignored` : ''}${p.truncated ? ` · list truncated to ${MAX_PORTFOLIO}` : ''}.</p>
    ${p.concentration ? `<p><strong>Concentration:</strong> ${esc(p.concentration.statement)}</p>` : ''}
    <p><strong>Evidence coverage:</strong> ${esc(p.evidenceCoverage.withDirectOrStrong)} with direct or strong comparables · ${esc(p.evidenceCoverage.contextOnly)} context only · ${esc(p.evidenceCoverage.none)} without relevant evidence.</p>
    <div class="dv-grid3">${dist('Priority', p.distributions.priority)}${dist('Lexical type', p.distributions.lexical)}${dist('Industry', p.distributions.industry)}${dist('Extension', p.distributions.extension)}${dist('Intrinsic profile', p.distributions.intrinsic)}${dist('Liquidity indicators', p.distributions.liquidity)}</div>
    <div class="dv-actions"><button type="button" class="val-btn" id="dvCsv">Download CSV</button><button type="button" class="val-btn dv-secondary" id="dvJson">Download JSON</button></div>
    <div class="table-scroll"><table class="ref-table dv-table"><thead><tr><th>Domain</th><th>Type</th><th>Industries</th><th>Intrinsic</th><th>Liquidity</th><th>Comparables</th><th>Risks</th><th>Priority</th></tr></thead><tbody>${rows}</tbody></table></div>
    ${p.invalid.length ? `<div class="dv-label">Not analysed</div>${list(p.invalid, i => `${esc(i.input)} <span class="dv-src">${esc(i.reason)}</span>`)}` : ''}
    <p class="dv-src">Indicators only: the portfolio view shows no market prices.</p>`;
}

async function runPortfolio() {
  const out = $('dvPortfolioOut'), btn = $('dvPortfolioBtn');
  let text = $('dvPortfolioText').value;
  const file = $('dvPortfolioFile').files?.[0];
  if (file) {
    if (file.size > 512 * 1024) { out.innerHTML = '<p class="error-msg" style="display:block">The file is larger than 512 KB.</p>'; return; }
    text += '\n' + await file.text();
  }
  if (!text.trim()) { out.innerHTML = '<p class="dv-note">Paste domain names or choose a text or CSV file first.</p>'; return; }
  btn.disabled = true;
  try {
    const eng = await getEngine();
    portfolioResult = await analyzePortfolio(eng, text, { onProgress: (i, n) => { out.textContent = `Analysing ${i} of ${n} in this browser…`; } });
    out.innerHTML = renderPortfolio(portfolioResult);
    $('dvCsv').addEventListener('click', () => download('sohadot-dive-portfolio.csv', portfolioCsv(portfolioResult), 'text/csv'));
    $('dvJson').addEventListener('click', () => download('sohadot-dive-portfolio.json', portfolioJson(portfolioResult, DIVE_VERSION), 'application/json'));
  } catch (err) {
    out.textContent = `Portfolio analysis failed: ${err?.message || err}`;
  } finally {
    btn.disabled = false;
  }
}

export function init() {
  const input = $('domainInput'), btn = $('valBtn');
  btn.addEventListener('click', () => evaluate(input.value));
  input.addEventListener('keydown', e => { if (e.key === 'Enter') evaluate(input.value); });
  $('dvPortfolioBtn')?.addEventListener('click', runPortfolio);
}

if (typeof document !== 'undefined') {
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
}
