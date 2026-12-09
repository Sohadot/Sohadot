# Security and privacy assessment

## Publication boundary

Private research, the institutional evidence registry, transaction intake, strategic findings, credentials
and coordination records stay in private Google Drive. The repository and the
Pages artifact contain only public code, public reference data and approved
evidence exports. Controls:

- `deploy/pages-manifest.json` is an explicit allowlist; `workers/**`,
  `research/**`, `tests/**`, `scripts/**` and `docs/**` are not published.
- `validatePackage()` rejects synthetic packages and Google Docs/Drive links in
  evidence packages.
- `tests/test_publication_boundaries.py` and the disclosure validator run in CI.

## Browser engine

| Threat | Control |
|---|---|
| Cross-site scripting from input, registry data or evidence | every value is escaped (`esc()` in `js/dive/ui.js`); links are rendered only for `https:` URLs, with `rel="noopener nofollow"`; a browser test injects markup through a mocked registry and asserts it is inert |
| Malformed or hostile input | `parseInput()` enforces LDH, label (63) and name (253) limits, Punycode validity, strips URL parts, rejects IP literals, ports and e-mail-like input; input length capped at 300 |
| Uncontrolled request volume | lookups only on explicit click; `RequestLimiter`: at most 3 concurrent requests, at least 350 ms between requests to one host, and a 5–300 s back-off after a 429 (honouring `Retry-After`); at most 24 extensions per run; 8 s timeout |
| Misleading availability claims | "no record", "no address" and failures are reported as such, never as availability |
| CSV injection in exports | cells starting with `= + - @` tab or CR are prefixed with `'` |
| Large uploads | portfolio files above 512 KB are refused; at most 500 names |

## Privacy of user queries

- Single-domain analysis and portfolio analysis run in the browser; names are
  not sent to SOHADOT.
- Opt-in lookups go from the browser to the registry's RDAP server and to
  Cloudflare DNS over HTTPS. The page says so before the button is pressed.
- Analysed names are not written into the page address, so they do not reach
  the page-view analytics used across sohadot.com. The analytics and
  advertising scripts on the page are unchanged by this work.
- RDAP registrant entities are never read or shown.

## Prepared usage-probe Worker (not deployed)

`workers/dive-lookup/handler.mjs`:

- **SSRF**: only registrable ICANN domains (PSL), no subdomains, ports, paths,
  IP literals or private suffixes; the target is resolved over DoH first and
  private, loopback, link-local, CGNAT, multicast and reserved addresses are
  refused; Workers cannot reach private networks in any case, which also
  closes the DNS-rebinding window.
- **Redirects**: followed manually, at most 3, only within the same
  registrable domain and only to http/https on default ports.
- **Resource limits**: 6 s per request, 12 s budget, 64 KiB body cap.
- **Abuse**: per-client rate limit (rate-limiting binding, else token bucket),
  6-hour cache, CORS limited to sohadot.com, JSON only.
- **Logging**: queried domains are not logged.

## Headers

`_headers` (inactive on GitHub Pages) now allows `connect-src https:` because
RDAP servers number more than a thousand hosts. If the CSP is ever enforced
through Cloudflare, a narrower list can be generated from
`data/dive/rdap_bootstrap.json`.

## Workflow integrity

`update-valuation.yml` no longer pushes to `main`. It runs every check and
opens (or updates) a review pull request from `automation/valuation-data-update`
with job-scoped `contents: write` and `pull-requests: write`; it never merges.
The repository setting "Allow GitHub Actions to create and approve pull
requests" must be enabled for the pull request step to succeed.

## Dependencies

No npm or pip runtime dependency was added. The engine uses browser and Node
built-ins (WHATWG URL, fetch, node:test). Reference data is vendored with its
licence and rebuilt by scripts that read a local upstream file.

## Residual risks

- RDAP servers that send 429 without CORS headers appear as network errors.
- WordNet glosses are shown verbatim (escaped); they can be dated.
- The risk module's well-known-mark list is short; it is not a trademark search.
