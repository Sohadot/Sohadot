// DIVE — Reported-sales benchmarks (NameBio free endpoints).
//
// Input:  the analysed name (identity and lexical segments) and the attributed
//         benchmark snapshot built by scripts/dive/build_namebio_benchmark.py.
// Output: the segments this name belongs to — its extension, and each
//         recognised word by its position in the name — with the number of
//         reported sales, their average and their highest price, the source,
//         the retrieval date and the limitations.
//
// A benchmark describes reported sales of a segment. It is never an estimate
// for this name: nothing here is read by the valuation, indicative or
// calibration code, and keyword and extension segments are never combined
// into one figure (they are separate marginal statistics). No percentile or
// distribution is inferred from an average and a maximum.

export const MIN_BENCHMARK_SALES = 10;

const PLACEMENT_TEXT = {
  exact: 'as the whole name',
  start: 'as the first word of a longer name',
  middle: 'inside a longer name',
  end: 'as the last word of a longer name',
};

export function placementOf(index, count) {
  if (count === 1) return 'exact';
  if (index === 0) return 'start';
  if (index === count - 1) return 'end';
  return 'middle';
}

// Words the snapshot can be asked about: lower-case Latin letters only (the
// snapshot holds English dictionary words), each once with its first position.
export function benchmarkWords(segments = []) {
  const out = [];
  const seen = new Set();
  segments.forEach((s, i) => {
    const word = String(s?.text || '').toLowerCase();
    if (!/^[a-z]{2,}$/.test(word) || seen.has(word)) return;
    seen.add(word);
    out.push({ word, placement: placementOf(i, segments.length) });
  });
  return out;
}

function figure(stat) {
  if (!stat) return { state: 'none', n: 0 };
  if (stat.n < MIN_BENCHMARK_SALES) return { state: 'too_few', n: stat.n };
  return { state: 'shown', n: stat.n, avg_usd: stat.avg_usd, max_usd: stat.max_usd };
}

export async function analyzeBenchmark(identity, lexical, data) {
  const index = await data.benchmarkIndex();
  if (!index) return { state: 'not_published' };
  const meta = {
    source: index.source, source_url: index.source_url, terms_url: index.terms_url,
    attribution: index.attribution, retrieved_at: index.retrieved_at, scope: index.scope,
    limitations: index.limitations || [],
  };
  const extStats = index.extensions?.[String(identity?.suffix || '').toLowerCase()] || null;
  const extension = {
    extension: identity?.suffix || null,
    retail: figure(extStats?.all_time_retail),
    wholesale: figure(extStats?.all_time_wholesale),
    pastYear: figure(extStats?.past_year_mixed),
  };
  const shards = new Set(index.keyword_shards || []);
  const keywords = [];
  for (const { word, placement } of benchmarkWords(lexical?.segments)) {
    if (!shards.has(word[0])) continue;
    const shard = await data.benchmarkShard(word[0]);
    const stats = shard?.[word];
    if (!stats) continue;
    keywords.push({ word, placement, placementText: PLACEMENT_TEXT[placement], ...figure(stats[placement]) });
  }
  return {
    state: 'loaded',
    use: 'benchmark_only',
    ...meta,
    extension,
    keywords,
    note: 'Reported-sales benchmark for the segments this name belongs to. It is not an estimate for this name, and the keyword and extension figures are separate segments that are not combined.',
  };
}
