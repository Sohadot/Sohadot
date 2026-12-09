# DIVE 3.0 modules

Each module is a pure function of its inputs plus versioned reference data.
Every module returns `facts` (observed, with source), `interpretations`
(reasoned) and `limitations` where relevant, and the confidence module
assembles them into a trace. Test files are in `tests/dive/`.

| # | Module | File | Inputs | Outputs | Key rules | Limitations | Tests |
|---|---|---|---|---|---|---|---|
| 1 | Domain identity | `identity.js` | raw text | status (`valid`, `subdomain`, `private_suffix`, `reserved`, `unsupported`, `invalid`), registrable domain (ASCII + Unicode), label, suffix, scripts, notes | URL/email/IP/port stripping, trailing dot, case; LDH and length rules (63/253); IDNA via WHATWG URL (UTS-46) + RFC 3492 punycode; PSL with ICANN and private sections, wildcards and exceptions; mixed-script and Latin look-alike detection | Confusable detection covers Cyrillic/Greek look-alikes of Latin, not every Unicode confusable | `identity.test.mjs` |
| 2 | Lexical | `lexical.js` | identity | status (dictionary, rare, multilingual, compound, partial compound, geographic, personal name, acronym, letter string, numeric, alphanumeric, invented pronounceable, unpronounceable, recognised mark, non-Latin IDN), segments, register, rarity, pronounceability, ambiguity | Dynamic-programming segmentation with per-segment costs; WordNet morphology; register (scientific/medical/technical/industrial/professional) separate from rarity; acronyms and marks checked before words | English-centred; multilingual coverage limited to five European languages; WordNet 3.0 (2006) lacks recent coinages | `lexical-semantic.test.mjs` |
| 3 | Semantic | `semantic.js` | identity, lexical | meanings, industries (with evidence and strength), functions, specificity, breadth, clarity, memorability, coherence, extension fit | Industries only from whole tokens or WordNet topics; a direct keyword suppresses topic links; extension fit neutral for legacy and ccTLDs unless aligned | Curated industry lexicon (21 industries); first-sense meanings | `lexical-semantic.test.mjs` |
| 4 | Commercial & buyer | `commercial.js` | identity, lexical, semantic, cross-TLD | buyer categories, use cases, suitability (business/product/institutional), breadth, strategic indicators, brand architecture | Buyer categories are possibilities with a stated basis; no buyer, intention or probability is invented | Category lists are curated | `validation-commercial.test.mjs` |
| 5 | Registration | `registration.js` | registrable domain | state (`registered`, `no_record`, `reserved`, `unsupported`, `rate_limited`, `error`), created/changed/expires, registrar, status, nameservers, parking indicator, DNSSEC, interpretation | IANA bootstrap + supplementary list; per-host gaps, concurrency limit and 429 back-off; 8 s timeout; registrant entities never read; creation date labelled "current registration" | No RDAP for some ccTLDs (.de, .co, .me, .ch …); 429 responses without CORS appear as network errors | `lookups.test.mjs` |
| 6 | Cross-TLD | `crosstld.js` | identity, semantic | per extension: registry state, created, usage (`active`, `redirect`, `parked`, `for_sale`, `resolves`, `no_address`, `unknown`), adoption summary | Configurable set (16 default, max 24, plus semantically matched new gTLDs); DoH address check; parking nameservers; no price effect | Website content is inspected only by the optional usage-probe Worker, which is not activated | `lookups.test.mjs` |
| 7 | Market | `market.js` | approved evidence | descriptive statistics (quantiles, bands, extension, venue, market side, evidence status, decade medians), exceptional sales, selection-bias note, aggregate state | Descriptive only; aggregates shown only from an approved aggregate file | Current package is small and biased to publicised high-value sales | `evidence-comparables.test.mjs` |
| 8 | Comparable sales | `comparables.js` | identity, lexical, semantic, evidence | classes A–E with reasons, exclusions, flags; state (`calibration_evidence`, `relevant_not_calibration_eligible`, `context_only`, `insufficient`, `no_evidence`) | Relevance from same label, shared meaning family, industry, function, structure; A/B require the same extension; ordering by class then recency, never price; D never shown; E excluded | Relevance labels for validation have one reviewer | `evidence-comparables.test.mjs` |
| 9 | Buyer intelligence | within `commercial.js` | — | — | see 4 | — | — |
| 10 | Risk | `risk.js` | full context | items (category, level, finding, basis, note), summary, `brand` (ordinary meaning, known commercial identities, distinctiveness, potential conflict, documented trademark information), trademark search links | Brand indicators separate an ordinary word that is also a business name (notice) from a distinctive known name (high, or caution when it is one whole word of a longer name); indicators for regulated terms, ambiguity, confusables, extension mismatch, complexity, concentration, evidence and registration uncertainty | Not legal advice; no trademark register is queried, so documented trademark information is always "not checked"; identity list limited to Wikidata items above the threshold; brand indicators change no price or score | `valuation-calibration.test.mjs` |
| 11 | Development | `development.js` | full context | stage (from evidence) and defensible paths (from meaning) | Stage requires usage evidence; paths are concepts, not value | Usage evidence limited to DNS/parking unless the Worker is activated | `valuation-calibration.test.mjs` |
| 12 | Multidimensional valuation | `valuation.js`, `calibration.js` | full context, calibration config | six dimensions: intrinsic, wholesale, retail, strategic, development, developed | Never summed; monetary dimensions only through the activated calibration; two significant figures | Financial method inactive (see VALIDATION.md) | `valuation-calibration.test.mjs` |
| 13 | Liquidity | `liquidity.js` | full context | level, factors, Value–Liquidity Matrix cell | Explicit thresholds; no sale probability or time-to-sale | Market-activity factors unknown without evidence | `valuation-calibration.test.mjs` |
| 14 | Portfolio | `portfolio.js` | text list (≤ 500) | rows, distributions, concentration, evidence coverage, priority groups, CSV/JSON export | Runs locally, no lookups; CSV neutralises spreadsheet formulas | No prices in portfolio output | `portfolio.test.mjs` |
| 15 | Confidence & explainability | `confidence.js` | full context | per-component confidence; trace of facts, calculations, evidence, assumptions, interpretations, limitations | Confidence separate from value | Levels are rule-based, not statistically calibrated | `valuation-calibration.test.mjs` |
| — | Validation framework | `validation.js` | labelled pairs, transactions | temporal split, leakage control, retrieval and price metrics | See VALIDATION.md | — | `validation-commercial.test.mjs` |
| — | Usage probe (prepared) | `workers/dive-lookup/` | domain | usage state | SSRF controls (see SECURITY_PRIVACY.md) | Not deployed | `handler.test.mjs` |

## Reference data (`data/dive/`)

| File | Source | Licence | Rebuild |
|---|---|---|---|
| `psl.json` | Public Suffix List | MPL-2.0 | `scripts/dive/build_psl.py` |
| `wordnet/*.json` | Princeton WordNet 3.0 | WordNet 3.0 licence (`wordnet/LICENSE-WORDNET.txt`) | `scripts/dive/build_wordnet.py` |
| `rdap_bootstrap.json` | IANA RDAP bootstrap (dns.json) | public registry data | `scripts/dive/build_rdap_bootstrap.py` |
| `lexicon.json` | curated by SOHADOT | — | edited by review |
| `brands.json` | Wikidata items that are businesses or brands with articles in at least 30 Wikipedia language editions (one general criterion, no name-specific additions). The edition count is a notability heuristic only, not evidence of trademark rights, commercial importance or legal risk. Until the script has run the file is an empty placeholder (`status: not_built`); the engine then reports the list as unavailable and checks only the curated marks | CC0 1.0 | `scripts/dive/build_brand_indicators.py` |
| `tld_profiles.json` | curated by SOHADOT | — | edited by review |
| `calibration.json` | method and activation gate | — | changed only by General Management decision |
| `evidence/approved-comps.v1.json` | transitional reference package from the public research registry | each record cites its source | `scripts/dive/build_reference_package.py` |
| `config.json` | runtime switches (usage probe endpoint, DoH resolver, portfolio limit) | — | — |

The engine also reads the site's existing attested word lists
(`data/english_words.json`, `data/extended_words.json`,
`data/multilingual_words.json`, `data/names.json`). It does not read
`data/valuation_keywords.json`, any curated rare-word list, or any portfolio file.
