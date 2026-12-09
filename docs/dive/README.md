# SOHADOT Domain Intelligence & Valuation Engine (DIVE) 3.0

Beyond Price. Understand Value: what a domain is, what it could become, and
what the evidence supports.

DIVE replaces the 2.x single-score valuation model on `/valuation.html`. It is a
set of ES modules in `js/dive/` that run unchanged in the browser and in Node
(data is injected through `fetchJson`), plus versioned reference data in
`data/dive/`.

| Document | Contents |
|---|---|
| [MODULES.md](MODULES.md) | Every module: inputs, outputs, rules, limitations, tests |
| [EVIDENCE_CONTRACT.md](EVIDENCE_CONTRACT.md) | `approved-comps.v1` package schema, gates, import/export flow |
| [VALIDATION.md](VALIDATION.md) | Validation framework, metrics and current results |
| [SECURITY.md](SECURITY.md) | Threat model, controls, publication boundary |
| [ZERO_COST.md](ZERO_COST.md) | Dependencies, free-service limits, expenditure |
| [DEPLOYMENT_AND_ROLLBACK.md](DEPLOYMENT_AND_ROLLBACK.md) | Release, activation and rollback procedures |
| [BEFORE_AFTER.md](BEFORE_AFTER.md) | v2.5 compared with V3 on the Phase 0 probe set |

## Data flow

```
input ─► identity (PSL, IDNA) ─► lexical (WordNet, word lists) ─► semantic
          │                                                        │
          │        approved evidence package ─► comparables (A–E) ─┤
          │                                   └► market (descriptive)
          ▼                                                        ▼
   [opt-in] registration (RDAP) + cross-TLD (RDAP, DoH) ─► commercial, development,
                                                            risk, valuation (6 dims),
                                                            liquidity, confidence, trace
```

`engine.analyze()` runs every local module. `engine.lookups()` runs the opt-in
network modules only when the visitor asks, then re-assembles the modules that
depend on them.

## Principles enforced in code and tests

- Missing evidence yields an explicit evidence-insufficient state, never a
  substitute figure (`valuation.js`, `calibration.js`).
- Comparables are classed by relevance and never ordered by price; a different
  extension is capped at class C (`comparables.js`).
- The six value dimensions are never added together (`valuation.js`).
- No module reads ownership or portfolio data; an ownership-neutrality test runs
  on every change (`scripts/dive/validate.mjs`, `tests/test_dive_engine.py`).
- "No registry record" and "no DNS address" are never reported as availability
  (`registration.js`, `crosstld.js`).
- Financial calibration is INACTIVE until eligible evidence, a frozen holdout,
  an accepted validation report and General Management thresholds all exist;
  `scripts/validate_valuation_disclosures.py` fails if it is switched on early.

## Running

```
node --test tests/dive/*.test.mjs workers/dive-lookup/*.test.mjs
python3 -m unittest tests.test_dive_engine tests.test_valuation_v3_browser
node scripts/dive/validate.mjs            # relevance + neutrality gates
node scripts/dive/before_after.mjs        # comparison table
python3 scripts/dive/build_reference_package.py --check
```

Rebuilding reference data (maintainers): `scripts/dive/build_psl.py`,
`build_wordnet.py`, `build_rdap_bootstrap.py`, each reading an upstream file
given on the command line and writing a deterministic JSON output.
