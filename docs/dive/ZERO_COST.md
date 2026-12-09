# Zero-cost assessment

Authorised additional expenditure: **$0**. Actual expenditure: **$0**.

| Component | Service | Cost | Free-tier limit and degradation |
|---|---|---|---|
| Engine and page | GitHub Pages (existing) | $0 | static files; about 13 MB of WordNet shards are loaded lazily, one shard of about 25 KB per first letter pair |
| Reference data | WordNet 3.0, Public Suffix List, IANA bootstrap | $0 | vendored; licences included |
| Registry facts | registry RDAP servers, called from the visitor's browser | $0 | per-registry rate limits; the engine backs off and reports `rate_limited`; extensions without public RDAP report `unsupported` |
| DNS observations | Cloudflare DNS over HTTPS (public resolver) | $0 | on failure the usage state stays `unknown` |
| CI | GitHub Actions (public repository) | $0 | standard runners |
| Usage probe (prepared, not active) | Cloudflare Workers Free plan, Cache API, rate-limiting binding | $0 if activated on the free plan; the rate-limiting binding must be confirmed free on the plan before activation, otherwise it is omitted and the built-in limiter is used | 100,000 requests/day; when exhausted the page falls back to DNS and nameserver indicators |

Not used: paid APIs, Cloudflare KV, D1 or R2, paid Workers plans, external
databases, accounts or subscriptions. No paid service was activated or
configured.
