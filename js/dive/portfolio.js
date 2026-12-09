// DIVE module 13b — Portfolio Intelligence.
//
// Runs entirely in the visitor's browser: the list is never uploaded and no
// external lookup is made. Produces distributions, concentration, evidence
// coverage, development, liquidity and risk summaries, rule-based priority
// groups and CSV/JSON exports.

export const MAX_PORTFOLIO = 500;

export function parseList(text) {
  const items = String(text || '')
    .split(/[\s,;]+/)
    .map(s => s.trim().replace(/^["']|["']$/g, ''))
    .filter(s => s && /\./.test(s) && !/^(domain|domains|name)$/i.test(s));
  const seen = new Set(); const unique = [];
  for (const i of items) { const k = i.toLowerCase(); if (!seen.has(k)) { seen.add(k); unique.push(i); } }
  return { items: unique.slice(0, MAX_PORTFOLIO), truncated: unique.length > MAX_PORTFOLIO, duplicates: items.length - unique.length };
}

const PRIORITY_RULES = [
  { id: 'review', label: 'Review first (risk)', test: r => r.risk.summary.high > 0, why: 'high-level risk indicator' },
  { id: 'evidence', label: 'Market evidence available', test: r => r.comparables.direct.length + r.comparables.strong.length > 0, why: 'direct or strong comparable transactions exist' },
  { id: 'develop', label: 'Development candidates', test: r => r.development.possibilities.length >= 3 && r.semantic.clarity.level === 'clear', why: 'clear meaning with several defensible development paths' },
  { id: 'brand', label: 'Brandable names', test: r => ['invented_pronounceable', 'partial_compound'].includes(r.lexical.status) && r.lexical.pronounceability?.level === 'pronounceable', why: 'pronounceable coined names' },
  { id: 'hold', label: 'Other names', test: () => true, why: 'no rule above applies' },
];

function count(list, key) {
  const m = new Map();
  for (const x of list) for (const k of [].concat(key(x))) m.set(k, (m.get(k) || 0) + 1);
  return [...m.entries()].sort((a, b) => b[1] - a[1]).map(([k, n]) => ({ key: k, n }));
}

export async function analyzePortfolio(engine, text, { onProgress = null, now = new Date() } = {}) {
  const parsed = parseList(text);
  const reports = [], invalid = [];
  for (const [i, d] of parsed.items.entries()) {
    const r = await engine.analyze(d, { now });
    if (r.ok) reports.push(r); else invalid.push({ input: d, reason: r.identity.error?.message || r.identity.status });
    onProgress?.(i + 1, parsed.items.length);
  }
  const rows = reports.map(r => {
    const group = PRIORITY_RULES.find(p => p.test(r));
    return {
      domain: r.identity.registrable.unicode, ascii: r.identity.registrable.ascii,
      extension: '.' + r.identity.suffixUnicode, length: r.identity.length,
      lexical: r.lexical.status, register: r.lexical.register?.register || '',
      industries: r.semantic.industries.map(i => i.label), clarity: r.semantic.clarity.level,
      intrinsic: r.valuation.dimensions[0].detail.level, liquidity: r.liquidity.level,
      comparables: r.comparables.state, development: r.development.possibilities.map(p => p.label),
      risks: r.risk.items.filter(i => i.level !== 'notice').map(i => i.finding),
      priority: group.label, priorityReason: group.why,
    };
  });
  const n = rows.length || 1;
  const industries = count(rows, r => r.industries.length ? r.industries : ['No mapped industry']);
  const top = industries[0];
  return {
    total: rows.length, invalid, truncated: parsed.truncated, duplicates: parsed.duplicates,
    rows,
    distributions: {
      lexical: count(rows, r => r.lexical), extension: count(rows, r => r.extension), industry: industries,
      length: count(rows, r => r.length <= 5 ? '≤5' : r.length <= 8 ? '6–8' : r.length <= 12 ? '9–12' : '13+'),
      intrinsic: count(rows, r => r.intrinsic), liquidity: count(rows, r => r.liquidity), priority: count(rows, r => r.priority),
    },
    concentration: top ? { industry: top.key, share: Math.round((top.n / n) * 100), statement: `${Math.round((top.n / n) * 100)}% of analysed names relate to ${top.key}.` } : null,
    evidenceCoverage: { withDirectOrStrong: rows.filter(r => ['calibration_evidence', 'relevant_not_calibration_eligible'].includes(r.comparables)).length, contextOnly: rows.filter(r => r.comparables === 'context_only').length, none: rows.filter(r => ['insufficient', 'no_evidence'].includes(r.comparables)).length },
    riskCount: rows.filter(r => r.risks.length).length,
    privacy: 'Processed in this browser only. The list was not sent to SOHADOT or to any registry.',
    generatedAt: now.toISOString(),
  };
}

const csvCell = v => {
  const s = Array.isArray(v) ? v.join('; ') : String(v ?? '');
  const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s; // neutralise spreadsheet formulas
  return /[",\n;]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};

export function portfolioCsv(result) {
  const cols = ['domain', 'ascii', 'extension', 'length', 'lexical', 'register', 'industries', 'clarity', 'intrinsic', 'liquidity', 'comparables', 'development', 'risks', 'priority', 'priorityReason'];
  return [cols.join(','), ...result.rows.map(r => cols.map(c => csvCell(r[c])).join(','))].join('\n') + '\n';
}

export function portfolioJson(result, engineVersion) {
  return JSON.stringify({ engine: `SOHADOT DIVE ${engineVersion}`, generatedAt: result.generatedAt, note: 'Analytical indicators only; no market prices.', ...result }, null, 2);
}
