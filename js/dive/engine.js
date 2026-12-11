// SOHADOT Domain Intelligence & Valuation Engine (DIVE) V3 — orchestrator.
//
// analyze()      runs every local module (no network beyond the site's own
//                data files) and returns a complete report.
// lookups()      runs the opt-in registry and cross-TLD lookups for a
//                report and re-assembles the modules that depend on them.
// Every report carries the engine version, data versions and a timestamp.

import { DIVE_VERSION, createDataSource } from './data.js';
import { analyzeIdentity } from './identity.js';
import { Lexicon, analyzeLexical, scoringView } from './lexical.js';
import { analyzeSemantic } from './semantic.js';
import { analyzeCommercial } from './commercial.js';
import { lookupRegistration, RequestLimiter, registrationHistory, archiveEarliest } from './registration.js';
import { analyzeCrossTld, discoverRegistrations } from './crosstld.js';
import { loadEvidence } from './evidence.js';
import { findComparables } from './comparables.js';
import { analyzeMarket } from './market.js';
import { analyzeBenchmark } from './benchmark.js';
import { activationState } from './calibration.js';
import { multidimensionalValuation } from './valuation.js';
import { analyzeLiquidity } from './liquidity.js';
import { analyzeRisk } from './risk.js';
import { analyzeDevelopment } from './development.js';
import { confidenceReport, traceability } from './confidence.js';

export async function createEngine(fetchJson, { evidenceOverride = null, calibrationOverride = null, evidenceMode = 'production', includeUnpublished = false } = {}) {
  const data = createDataSource(fetchJson, { evidenceOverride, includeUnpublished });
  const lexicon = await new Lexicon(data).init();
  const [evidence, calibration, aggregates, psl] = await Promise.all([
    loadEvidence(data, { mode: evidenceMode }),
    calibrationOverride ? Promise.resolve(calibrationOverride) : data.calibration(),
    data.aggregates(),
    data.psl(),
  ]);
  const activation = activationState(calibration, evidence.counts, calibration?.holdout_status);
  const profileCache = new Map();
  const limiter = new RequestLimiter();
  const engine = {
    version: DIVE_VERSION, data, lexicon, evidence, calibration, activation, aggregates, limiter,
    dataVersions: { psl: psl.version, lexicon: lexicon.lex.version, evidence: evidence.meta?.export_version || null, calibration: calibration?.method_version || null },

    async analyze(raw, { now = new Date() } = {}) {
      const identity = await analyzeIdentity(raw, data);
      if (!identity.label) return { ok: false, version: DIVE_VERSION, identity, generatedAt: now.toISOString() };
      const lexical = await analyzeLexical(identity, data, lexicon);
      // Meaning and comparables are built from the structural reading; a brand match is reported,
      // never used as an input.
      const structural = scoringView(lexical);
      const semantic = await analyzeSemantic(identity, structural, data);
      const comparables = await findComparables({ identity, lexical: structural, semantic }, evidence, data, lexicon, { now, profileCache });
      const market = analyzeMarket(evidence, { identity }, comparables, aggregates);
      // Reported-sales benchmark: shown beside the analysis, never read by the valuation.
      const benchmark = await analyzeBenchmark(identity, lexical, data).catch(() => ({ state: 'unavailable' }));
      const base = { ok: true, version: DIVE_VERSION, dataVersions: engine.dataVersions, generatedAt: now.toISOString(), identity, lexical, semantic, comparables, market, benchmark, evidence: { state: evidence.state, counts: evidence.counts, meta: evidence.meta }, registration: { state: 'not_requested' }, crossTld: null, usage: null };
      return assemble(base, engine);
    },

    async lookups(report, { fetchImpl = globalThis.fetch, registration = true, archive = true, crossTld = true, extensions = null, usageEndpoint = null, includeDns = true, onProgress = null, now = new Date() } = {}) {
      if (!report.ok) return report;
      const next = { ...report };
      if (registration) {
        [next.registration, next.archive] = await Promise.all([
          lookupRegistration(report.identity.registrable.ascii, data, { fetchImpl, limiter, now }),
          archive ? archiveEarliest(report.identity.registrable.ascii, { fetchImpl, limiter }) : null,
        ]);
        onProgress?.({ stage: 'registration', result: next.registration });
      }
      if (crossTld) {
        next.crossTld = await analyzeCrossTld(report.identity, report.semantic, data, { extensions, lexical: report.lexical, fetchImpl, limiter, usageEndpoint, includeDns, now, onProgress: row => onProgress?.({ stage: 'crossTld', row }) });
      }
      if (next.registration?.state === 'registered' && next.registration.parkingIndicator) next.usage = { state: 'parked', source: 'RDAP nameservers' };
      return assemble(next, engine);
    },

    // Exact-label registration discovery on every extension in the inventory, independent of the
    // name's meaning. It uses its own limiter: more parallel requests across different registries,
    // the same spacing per registry server, and less spacing for the public DNS resolver.
    async discover(report, { fetchImpl = globalThis.fetch, multiLabel = true, signal = null, onProgress = null, now = new Date(), limiterOverride = null } = {}) {
      if (!report.ok) return null;
      const discoveryLimiter = limiterOverride || new RequestLimiter({ maxConcurrent: 8, minGapMs: 700, hostGapMs: { 'cloudflare-dns.com': 120 } });
      return discoverRegistrations(report.identity, data, { fetchImpl, limiter: discoveryLimiter, multiLabel, signal, onProgress, now });
    },
  };
  return engine;
}

export function assemble(base, engine) {
  const ctx = { ...base };
  ctx.history = registrationHistory(ctx.registration, ctx.comparables?.ownHistory, ctx.archive || null);
  ctx.commercial = analyzeCommercial(ctx.identity, ctx.lexical, ctx.semantic, engine.lexicon.lex, ctx.crossTld);
  ctx.development = analyzeDevelopment({ ...ctx, lexical: scoringView(ctx.lexical) });
  ctx.risk = analyzeRisk(ctx, engine.lexicon.lex);
  ctx.valuation = multidimensionalValuation(ctx, engine.calibration, engine.activation);
  ctx.liquidity = analyzeLiquidity(ctx);
  ctx.confidence = confidenceReport({ ...ctx, evidence: ctx.evidence });
  ctx.trace = traceability(ctx);
  ctx.summary = strategicSummary(ctx);
  return ctx;
}

export function strategicSummary(ctx) {
  const { identity, lexical, semantic, valuation, liquidity, risk, development, comparables } = ctx;
  const parts = [];
  const words = lexical.segments.filter(s => s.kind === 'word');
  const label = identity.registrable.unicode.split('.')[0];
  // A single word that is the accent-folded form of an IDN label is shown as written.
  // Every part of the name is shown, digits and unrecognised parts included ("ab" + "7"), so the
  // summary never reads as a shorter name than the one analysed.
  const parts0 = lexical.segments.filter(s => s.kind !== 'connector');
  const shown = words.length === 1 && parts0.length === 1 && label.normalize('NFD').replace(/\p{M}/gu, '') === words[0].text ? [label] : parts0.map(s => s.text);
  const kindLabel = lexical.status.replace(/_/g, ' ');
  const embedded = lexical.status === 'invented_pronounceable' ? words.filter(w => w.text.length >= 3).map(w => `“${w.text}”`) : [];
  const what = lexical.status === 'invented_pronounceable'
    ? `${identity.registrable.unicode} is a coined, pronounceable name with no fixed meaning${embedded.length ? ` (embedded word${embedded.length > 1 ? 's' : ''}: ${embedded.join(', ')})` : ''}`
    : semantic.meanings.length
    ? `${identity.registrable.unicode} reads as ${shown.map(t => `“${t}”`).join(' + ')}`
    : lexical.status === 'non_latin_idn'
      ? `${identity.registrable.unicode} is an internationalised name in ${identity.scripts.scripts.join(' and ')} script`
      : `${identity.registrable.unicode} is ${lexical.status === 'invented_pronounceable' ? 'a coined, pronounceable name with no fixed meaning' : `${/^[aeiou]/.test(kindLabel) ? 'an' : 'a'} ${kindLabel}${/(mark|name|word)$/.test(kindLabel) ? '' : ' name'}`}`;
  parts.push(`${what}.`);
  // A place joined to a trade leads with the local trade, as the opportunities and buyers do.
  const place = words.find(w => w.geo);
  const trade = place && semantic.industries.find(i => i.strength === 'direct')?.evidence.find(x => x.word !== place.text)?.word;
  if (trade) parts.push(`Its meaning points to a local "${trade}" trade in the ${place.geo} named (${semantic.industries.slice(0, 3).map(i => i.label).join(', ')}).`);
  else if (semantic.industries.length) parts.push(`Its meaning points to ${semantic.industries.slice(0, 3).map(i => i.label).join(', ')}.`);
  parts.push(`Intrinsic profile: ${valuation.dimensions[0].detail.level}.`);
  const retail = valuation.dimensions.find(d => d.id === 'retail');
  const pv = valuation.provisional;
  parts.push(retail.state === 'estimated' ? `Validated retail range: ${retail.summary}.`
    : pv?.released && pv.priceClass === 'weak_string' ? `Provisional indicative sale price under stated assumptions: under $${pv.upperBound} if it sells (weak-string class); not validated against sales. Likelihood of sale (unvalidated): ${pv.likelihoodOfSale.level}.`
    : pv?.released ? `Provisional indicative sale price under stated assumptions: about $${pv.central.toLocaleString('en-US')} if it sells (model range $${pv.low.toLocaleString('en-US')} – $${pv.high.toLocaleString('en-US')}); not validated against sales. Likelihood of sale (unvalidated): ${pv.likelihoodOfSale.level}.`
      : pv?.state === 'abstained' ? 'No price figure is stated: the name matches a recognised commercial identity, which a general model does not price.'
        : 'No price figure is stated: validated comparable evidence is not yet sufficient.');
  if (comparables.state === 'context_only' || comparables.state === 'relevant_not_calibration_eligible') parts.push('Related transactions are shown as market context.');
  if (comparables.ownHistory?.length) parts.push(`${comparables.ownHistory.length} documented sale(s) of this domain are listed as its own sales history, separately from comparables.`);
  parts.push(liquidity.level === 'not determined' ? 'Liquidity is not determined: too few factors can be assessed.' : `Liquidity indicators: ${liquidity.level}.`);
  if (risk.summary.high) parts.push(`${risk.summary.high} high-level risk indicator(s) need review.`);
  if (development.possibilities.length) parts.push(`Most defensible development path: ${development.possibilities[0].label.toLowerCase()}.`);
  return parts.join(' ');
}

export { RequestLimiter };
