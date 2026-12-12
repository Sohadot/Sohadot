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

- Single-domain analysis and portfolio analysis run in the browser. The page
  code does not upload or log complete analysed names, and does not write them
  into the page address.
- Opt-in lookups go from the browser to the registry's RDAP server and to
  Cloudflare DNS over HTTPS. The page says so before the button is pressed.
- Opt-in history lookups ask the Internet Archive availability API for the
  earliest capture of the name.
- Those optional services receive the name when the visitor asks for a lookup
  and may log it under their own policies; SOHADOT does not control their logs.
- No off-origin analysis request is made until the visitor explicitly asks for
  a lookup. Static same-origin reference files do load before that (below).
- The engine loads static reference files from the site itself (a version
  query only). WordNet dictionary shards are chosen by the first two letters
  of candidate words, so the hosting provider's request logs may reveal which
  two-letter shards were fetched (a shard pattern) — not the complete name,
  though a shard name can equal a two-letter label. A browser test checks every same-origin request against
  an allowlist of static paths: no request carries a complete domain in its
  address or body, and a permitted shard label may coincide with a two-letter
  name (tested with a two-letter and a compound name on desktop and mobile).
- `valuation.html` loads no third-party code: no tag manager, analytics or
  advertising scripts (they remain on other sohadot.com pages) and no web-font
  service (system font fallbacks are used).

## Content Security Policy (valuation.html)

GitHub Pages cannot send response headers and the root `_headers` file is not
applied, so the policy is a `<meta http-equiv="Content-Security-Policy">`
element placed before any script. `scripts/dive/valuation_csp.mjs` derives it
and CI fails if the page differs (`--check`; rewrite with `--write`).

- `default-src 'none'`; scripts only from the page's own origin plus the
  SHA-256 hash of each inline script (the navigation menu). No
  `'unsafe-inline'` or `'unsafe-eval'` for scripts; no wildcards.
- `connect-src`: the page's own origin, Cloudflare DNS over HTTPS, the
  Internet Archive, and each registry RDAP server listed in the bundled IANA
  bootstrap and RDAP supplement (380 origins at this version). A registry
  redirect to any other host is refused by the browser and reported as a
  failed lookup. No off-origin host is contacted until the visitor asks for a
  lookup; same-origin static files load as described above.
- The usage-probe endpoint is not in the policy; activating it requires a
  reviewed policy change (the generator refuses a configured endpoint).
- `style-src` keeps `'unsafe-inline'` for CSS only (style attributes in the
  page and the rendered report); it does not permit script.
- Limits: a meta policy cannot set `frame-ancestors`, `report-uri` or
  `sandbox`; those need a response header (for example a Cloudflare rule).
  A policy does not stop code it allows from reading the page; this is why the
  page allows no third-party code at all.
- If the navigation block changes (`scripts/sync_navigation.py`), rerun the
  generator so the inline-script hash matches.
- RDAP registrant entities are never read or shown.

## Prepared usage-probe Worker (not deployed)

`workers/dive-lookup/handler.mjs`:

- **SSRF**: only registrable ICANN domains (PSL), no subdomains, ports, paths,
  IP literals or private suffixes; the target is resolved over DoH first and
  private, loopback, link-local, CGNAT, multicast and reserved addresses are
  refused, including IPv4 addresses embedded in IPv6 forms (mapped,
  compatible, 6to4) and the Teredo, NAT64, ORCHID and documentation ranges;
  an answer that is not a recognisable address is refused. Workers cannot
  reach private networks in any case, which also closes the DNS-rebinding
  window.
- **Redirects**: followed manually, at most 3, only within the same
  registrable domain (the domain or its `www.` host) and only to http/https
  on default ports. A new host name is resolved and checked like the
  original before it is contacted.
- **Resource limits**: 6 s per request (DNS lookups included), 12 s budget,
  64 KiB body cap; at most about 15 subrequests per check against the free
  plan's 50; measured CPU about 3 ms for the one-off suffix-list setup and
  about 1 ms per page classification, against the free plan's 10 ms.
- **Failures**: any unexpected error returns a JSON `unknown` state; only
  completed observations are cached.
- **Abuse**: per-client rate limit (rate-limiting binding, else a
  per-isolate token bucket), 6-hour cache, CORS limited to sohadot.com, JSON
  only. The rate limit is keyed on the client address, which Cloudflare
  advises against because addresses can be shared; the page has no user
  accounts or keys, so the address is the only available key and the limit
  is set generously (20 per minute). Limits are approximate per Cloudflare
  location.
- **Privacy**: the Worker code does not log queried domains. The Cache API holds the
  result for each checked domain (not the visitor's address) for 6 hours.
- **Before activation**: confirm that the Rate Limiting binding carries no
  charge on the account's plan (Cloudflare's documentation does not state
  plan availability or price); deploy only on the Workers Free plan; then
  set `usage_probe_endpoint` in `data/dive/config.json`.

## Headers

`_headers` (inactive on GitHub Pages) now allows `connect-src https:` because
RDAP servers number more than a thousand hosts. If the CSP is ever enforced
through Cloudflare, a narrower list can be generated from
`data/dive/rdap_bootstrap.json`.

## Workflow integrity

The weekly `update-valuation.yml` workflow, which regenerated the retired
2.x sales file into the repository, has been removed together with that
file: no workflow may rebuild or commit sales records into this public
repository (enforced by `tests/test_dive_engine.py`). The permission rules
below still apply to every remaining workflow.

Minimum permissions:

| Scope | Permission | Why |
|---|---|---|
| workflow default | `contents: read` | every other job and step |
| `build` job | `contents: write` | push the automation branch (never `main`) |
| `build` job | `pull-requests: write` | open the review pull request |

No other permission is granted. The checkout does not keep the token
(`persist-credentials: false`), so generators and tests run without push
access; only the final step uses it.

Opening the pull request also needs the repository setting "Allow GitHub
Actions to create and approve pull requests". GitHub offers creation and
approval only as one setting. It is **optional**: without it, the run leaves
the data on the review branch and posts a warning with a link to open the
pull request by hand. If it is enabled, the approval half stays unused:
`tests/test_dive_engine.py` fails the build if any workflow calls a review,
approval or merge endpoint or pushes to `main`. As a further safeguard,
branch protection on `main` can require an approving review from a code
owner, so that no automated approval can count toward a merge.

## Dependencies

No npm or pip runtime dependency was added. The engine uses browser and Node
built-ins (WHATWG URL, fetch, node:test). Reference data is vendored with its
licence and rebuilt by scripts that read a local upstream file.

## Residual risks

- RDAP servers that send 429 without CORS headers appear as network errors.
- WordNet glosses are shown verbatim (escaped); they can be dated.
- The risk module's well-known-mark list is short; it is not a trademark search.
