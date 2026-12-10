// DIVE module 8 — Comparable Sales Intelligence (relevance first).
//
// Every candidate transaction is profiled with the same identity, lexical
// and semantic modules as the query, then assigned a relevance class:
//   A Direct      same label sold on the same extension (resale), or the
//                 same words in the same structure on the same extension
//   B Strong      same extension AND a shared industry AND a shared word or
//                 shared lexical structure
//   C Contextual  a shared industry, a shared word, or the same label on
//                 another extension — market context only
//   D Weak        structural similarity only (same structure or extension,
//                 no shared meaning) — never displayed as a comparable
//   E Excluded    no relation, or not a domain-only sale, or evidence not
//                 displayable
// Semantic relevance (the class a reviewer would assign from meaning, industry,
// structure and extension) is kept separate from eligibility (scope, rights,
// evidence status): an ineligible sale keeps its semantic class and is listed as
// excluded with its reason, never shown as a comparable price.
// The queried domain's own documented sales are its sales history, reported
// separately from sales of other domains.
// Ordering within a class: number of matching relevance features; equally
// relevant sales are then taken across sale years in a time-balanced order
// (oldest, newest, middle, then the remaining quartiles), so a display limit
// favours neither older nor newer evidence and no fixed cut-off year is used.
// Price is never used to rank or select. Sale dates are shown unchanged.
// Only A/B records that are also calibration-eligible may reach the
// financial calibration module. Unrelated sales are never substituted.

import { analyzeIdentity } from './identity.js';
import { analyzeLexical, scoringView } from './lexical.js';
import { analyzeSemantic } from './semantic.js';
import { assessOwnHistory } from './calibration.js';

export const CLASS_LABELS = {
  A: 'Direct comparable', B: 'Strong comparable', C: 'Contextual comparable (market context only)', D: 'Weak comparable (not used)', E: 'Excluded',
};

const STRUCTURE_GROUP = {
  dictionary_word: 'word', rare_word: 'word', multilingual_word: 'word', compound: 'compound', partial_compound: 'compound',
  geographic_compound: 'compound', geographic: 'place', personal_name: 'name', acronym: 'initials', letter_string: 'initials',
  numeric: 'numeric', alphanumeric: 'alphanumeric', invented_pronounceable: 'coined', unpronounceable_string: 'coined', recognised_mark: 'mark',
};

export async function profileDomain(domain, data, lexicon) {
  const identity = await analyzeIdentity(domain, data);
  if (!identity.label) return { identity, lexical: null, semantic: null };
  const lexical = scoringView(await analyzeLexical(identity, data, lexicon));
  const semantic = await analyzeSemantic(identity, lexical, data);
  return { identity, lexical, semantic };
}

function lemmas(lexical) {
  return new Set((lexical?.segments || []).filter(s => s.kind === 'word' && s.text.length >= 3).map(s => s.lemma || s.text));
}

export function relevance(query, cand, record, { now = new Date() } = {}) {
  const features = [];
  const reasons = [];
  const qi = query.identity, ci = cand.identity;
  const sameLabel = qi.label === ci.label;
  const sameExt = qi.suffix === ci.suffix;
  const qLem = lemmas(query.lexical), cLem = lemmas(cand.lexical);
  const sharedWords = [...qLem].filter(w => cLem.has(w));
  // An industry read from only part of the name ("pay" in payotis) is not a basis for relevance:
  // the whole name's market is not established, so sales are not matched on it.
  const qInd = new Set(query.semantic?.clarity?.level === 'partial' ? [] : (query.semantic?.industries || []).map(i => i.id));
  const sharedInd = (cand.semantic?.industries || []).filter(i => qInd.has(i.id)).map(i => i.label);
  const qStruct = STRUCTURE_GROUP[query.lexical?.status], cStruct = STRUCTURE_GROUP[cand.lexical?.status];
  const sameStruct = qStruct && qStruct === cStruct;
  const lenBand = n => (n <= 3 ? 's' : n <= 6 ? 'm' : n <= 10 ? 'l' : 'xl');
  const sameLen = lenBand(qi.length) === lenBand(ci.length);
  const sameExtClass = qi.extension?.class === ci.extension?.class;

  if (sameLabel) { features.push('same_label'); reasons.push(`same name "${qi.labelUnicode}"`); }
  if (sameExt) { features.push('same_extension'); reasons.push(`same extension .${qi.suffix}`); }
  if (sharedWords.length) { features.push('shared_words'); reasons.push(`shares ${sharedWords.map(w => `"${w}"`).join(', ')}`); }
  if (sharedInd.length) { features.push('shared_industry'); reasons.push(`same industry: ${sharedInd.join(', ')}`); }
  if (sameStruct) { features.push('same_structure'); reasons.push(`same structure (${qStruct})`); }
  if (sameLen) features.push('similar_length');
  // The sale's age is reported, but it is not a relevance feature: older and
  // recent sales of related names are equally relevant evidence of their time.
  const year = record.year;
  const age = year ? now.getUTCFullYear() - year : null;

  // Exclusions first: they do not depend on relevance.
  const exclusions = [];
  if (record.transaction_scope !== 'domain_only') exclusions.push(`not a domain-only sale (${record.transaction_scope.replace(/_/g, ' ')})`);
  if (!record.usable_for_display && !record.usable_for_calibration) exclusions.push(record.price_usd == null ? `price not usable (${record.fx_method})` : 'evidence not cleared for use');
  if (record.flags.some(f => /^(duplicate|superseded)/.test(f))) exclusions.push('duplicate or superseded record');
  if (record.secondary_observation) exclusions.push('another observation of the same sale is used (different amount basis)');
  if (!['VERIFIED', 'REPORTED'].includes(record.evidence_status)) exclusions.push(`evidence status ${record.evidence_status}`);
  if (sameLabel && sameExt && record.domain === qi.registrable.ascii) features.push('same_domain');

  let semanticClass;
  const semanticLink = sharedWords.length > 0 || sharedInd.length > 0;
  if (sameLabel && sameExt) semanticClass = 'A';
  else if (sameExt && sharedWords.length && sameStruct && setsEqual(qLem, cLem)) semanticClass = 'A';
  else if (sameExt && sharedInd.length && (sharedWords.length || sameStruct)) semanticClass = 'B';
  else if (semanticLink || sameLabel) semanticClass = 'C';
  else if (sameStruct || sameExt || (sameLen && sameExtClass)) semanticClass = 'D';
  else semanticClass = 'E';
  const cls = exclusions.length ? 'E' : semanticClass;
  if (cls === 'E' && !exclusions.length) exclusions.push('no semantic, commercial or structural relation');
  if (sameLabel && !sameExt && cls === 'C') reasons.push('different extension: shown as context only; no cross-extension price transfer is applied');
  return { cls, semanticClass, features, reasons, exclusions, age };
}

// Time-balanced order of sale years: oldest, newest, then repeated midpoints of
// the remaining gaps (breadth first), so any prefix spans the period evenly.
export function balancedOrder(n) {
  if (n <= 0) return [];
  if (n === 1) return [0];
  const out = [0, n - 1], queue = [[0, n - 1]];
  while (queue.length) {
    const [lo, hi] = queue.shift();
    if (hi - lo < 2) continue;
    const mid = Math.floor((lo + hi) / 2);
    out.push(mid);
    queue.push([lo, mid], [mid, hi]);
  }
  return out;
}

// Equally relevant items: one per sale year per round, years in time-balanced
// order, undated items last. Deterministic and price-blind.
export function spreadByPeriod(items) {
  const tiers = new Map();
  for (const it of items) {
    const k = it.features.length;
    if (!tiers.has(k)) tiers.set(k, []);
    tiers.get(k).push(it);
  }
  const out = [];
  for (const k of [...tiers.keys()].sort((a, b) => b - a)) {
    const byYear = new Map();
    for (const it of tiers.get(k).sort((a, b) => (a.sale_date || '').localeCompare(b.sale_date || '') || a.domain.localeCompare(b.domain) || a.tx_id.localeCompare(b.tx_id))) {
      const y = it.year ?? 'undated';
      if (!byYear.has(y)) byYear.set(y, []);
      byYear.get(y).push(it);
    }
    const years = [...byYear.keys()].filter(y => y !== 'undated').sort((a, b) => a - b);
    const queues = balancedOrder(years.length).map(i => byYear.get(years[i]));
    if (byYear.has('undated')) queues.push(byYear.get('undated'));
    while (queues.some(q => q.length)) for (const q of queues) if (q.length) out.push(q.shift());
  }
  return out;
}

// Period coverage of the shown comparables: how many distinct sale years are
// represented. Descriptive only; it is not a trend.
export function periodCoverage(items) {
  const years = [...new Set(items.map(i => i.year).filter(Boolean))].sort((a, b) => a - b);
  return { earliest: years[0] ?? null, latest: years[years.length - 1] ?? null, distinctYears: years.length, undated: items.filter(i => !i.year).length };
}

function setsEqual(a, b) {
  return a.size === b.size && [...a].every(x => b.has(x));
}

export async function findComparables(query, evidence, data, lexicon, { now = new Date(), profileCache = null } = {}) {
  const out = { ownHistory: [], excludedRelevant: [], direct: [], strong: [], context: [], weakCount: 0, excludedCount: 0, considered: 0, state: null, explanation: null, calibrationInputs: [] };
  if (!query.identity?.label || !evidence?.records?.length) {
    out.state = 'no_evidence';
    out.explanation = evidence?.state === 'rejected'
      ? 'The evidence package failed validation, so no transactions were considered.'
      : 'No approved transaction evidence is available.';
    return out;
  }
  const cache = profileCache || new Map();
  // In the public engine a record without a display right is not considered at all: it is not
  // listed, named, counted or used, so no detail of it can reach the page.
  const publicContext = (evidence.context || 'public') === 'public';
  const ownRecords = [];
  for (const record of evidence.records) {
    if (publicContext && record.display_right === false) continue;
    out.considered++;
    if (!cache.has(record.domain)) cache.set(record.domain, await profileDomain(record.domain, data, lexicon));
    const cand = cache.get(record.domain);
    if (!cand.lexical) { out.excludedCount++; continue; }
    const rel = relevance(query, cand, record, { now });
    const item = {
      tx_id: record.tx_id, domain: record.domain, displayDomain: cand.identity.registrable?.unicode || record.domain,
      price_usd: record.price_usd, price_original: record.currency !== 'USD' ? `${record.sale_price.toLocaleString('en-US')} ${record.currency}` : null,
      fx_method: record.fx_method, sale_date: record.sale_date, date_precision: record.date_precision, date_bounds: record.date_bounds || null, year: record.year ?? null,
      marketplace: record.marketplace, venue_class: record.venue_class, market_side: record.market_side,
      evidence_status: record.evidence_status, source_reference: record.source_reference, price_precision: record.price_precision,
      relevance: rel.cls, semanticClass: rel.semanticClass, relevanceLabel: CLASS_LABELS[rel.cls], reasons: rel.reasons, features: rel.features, exclusions: rel.exclusions,
      calibrationEligible: record.usable_for_calibration && ['A', 'B'].includes(rel.cls),
      flags: record.flags, notes_public: record.notes_public || null,
    };
    // The queried domain's own sales are its history, not comparables of another domain.
    // Only records with a display right are listed; nothing is said about any other.
    if (record.domain === query.identity.registrable?.ascii) {
      if (record.usable_for_display) { out.ownHistory.push({ ...item, calibrationEligible: false }); ownRecords.push(record); }
      continue;
    }
    if (rel.cls === 'E' && ['A', 'B', 'C'].includes(rel.semanticClass) && record.display_right) out.excludedRelevant.push({ tx_id: record.tx_id, domain: record.domain, displayDomain: item.displayDomain, semanticClass: rel.semanticClass, exclusions: rel.exclusions, year: item.year });
    if (rel.cls === 'A') out.direct.push(item);
    else if (rel.cls === 'B') out.strong.push(item);
    else if (rel.cls === 'C') out.context.push(item);
    else if (rel.cls === 'D') out.weakCount++;
    else out.excludedCount++;
  }
  for (const k of ['direct', 'strong', 'context']) out[k] = spreadByPeriod(out[k]);
  out.context = out.context.slice(0, 8);
  out.ownHistoryAssessment = assessOwnHistory(ownRecords, { now });
  out.ownHistory.sort((a, b) => (a.sale_date || '').localeCompare(b.sale_date || '') || a.tx_id.localeCompare(b.tx_id));
  out.excludedRelevant = out.excludedRelevant.sort((a, b) => a.semanticClass.localeCompare(b.semanticClass) || a.domain.localeCompare(b.domain)).slice(0, 8);
  out.periodCoverage = periodCoverage([...out.direct, ...out.strong, ...out.context]);
  out.calibrationInputs = [...out.direct, ...out.strong].filter(x => x.calibrationEligible);
  const ab = out.direct.length + out.strong.length;
  if (ab && out.calibrationInputs.length) out.state = 'calibration_evidence';
  else if (ab) out.state = 'relevant_not_calibration_eligible';
  else if (out.context.length) out.state = 'context_only';
  else out.state = 'insufficient';
  out.explanation = {
    calibration_evidence: `${out.calibrationInputs.length} direct or strong comparable(s) are cleared for financial calibration.`,
    relevant_not_calibration_eligible: 'Relevant comparable sales exist, but none is cleared for financial modelling (modelling rights or verification are missing). They are shown for context.',
    context_only: 'No direct or strong comparable sales were found. The transactions shown share an industry, a word or the name with this domain and are market context only; they do not set its value.',
    insufficient: `None of the ${out.considered} approved transactions is related to this domain by meaning, industry or name. No unrelated sales are substituted.`,
  }[out.state];
  return out;
}
