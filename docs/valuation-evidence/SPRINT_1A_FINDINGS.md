# Sprint 1A Findings and Unresolved Questions

> **Note (2026-12-10):** individual sale amounts and the names of individual records were removed from this document. Record-level sales data whose source rights are unresolved is kept privately and is no longer published in this repository. The analysis and conclusions are unchanged.


- **Sprint:** 1A, Comparable Sales Evidence Registry & Independent Holdout Foundation
- **Baseline:** `main` at `262b875` (PR #44 merged)
- **Date:** 2026-10-09 (revised twice the same day after independent reviews)
- **Production impact:** none. The engine, published comps, public pages and
  engine baseline are unchanged.

## 1. What was built

| Deliverable | Location |
| --- | --- |
| Transaction Evidence Registry v1 (standard) | `docs/valuation-evidence/TRANSACTION_EVIDENCE_REGISTRY_V1.md` |
| Registry data (49 transactions, version 1.2.0) | `research/valuation-evidence/registry/transactions.v1.json` |
| Structural JSON Schema | `research/valuation-evidence/schema/transaction-evidence.v1.schema.json` |
| Seed-45 investigation (data and generated matrix) | `research/valuation-evidence/investigations/seed-45.v1.json`, `docs/valuation-evidence/SEED_45_INVESTIGATION.md` |
| Source Reliability & Data Rights Matrix | `docs/valuation-evidence/SOURCE_RELIABILITY_AND_RIGHTS_MATRIX.md` |
| Independent Holdout Protocol and status (`NOT_READY`) | `docs/valuation-evidence/INDEPENDENT_HOLDOUT_PROTOCOL.md`, `research/valuation-evidence/holdout/status.v1.json` |
| Validator and matrix renderer | `scripts/validate_evidence_registry.py`, `scripts/render_seed_investigation.py` |
| Tests | `tests/test_evidence_registry.py` |

## 2. Investigation results

**Method.**
1. A web search per seed sale located candidate sources.
2. Every source used as evidence was then fetched and its quoted passage
   checked against the raw document text. The registry records 45 such
   passages, each with a locator and a SHA-256 of the retrieved bytes.
3. Search summaries are kept only as leads (12 recorded).

No paid sources, APIs or scraping of restricted services were used.

**Registry transactions (49):**

| Evidence status | Count | Role | Count |
| --- | --- | --- | --- |
| VERIFIED | 8 | CALIBRATION_CANDIDATE | 0 |
| REPORTED | 20 | HOLDOUT_CANDIDATE | 0 |
| DISPUTED | 1 | REFERENCE_ONLY | 17 |
| UNVERIFIED | 20 | EXCLUDED | 12 |
| | | UNDETERMINED | 20 |

**The 45 seed records against the reviewed evidence:**

| Result | Records |
| --- | --- |
| Consistent | 15 |
| No evidence found | 18 |
| Not a domain-only sale | 7 |
| Price or date conflict | 3 |
| Price never disclosed | 2 |

Record-level findings (which records were not domain-only, which had price
or date conflicts, which were verified and from which filings, and the one
disputed record) are kept privately with the registry. In summary: the
verified records are strategic landmark sales, bundles and business
acquisitions, several from public-company filings and two on broker
attestation only.

## 3. What this means for the published comps

1. **No published comp is fit for calibrating ordinary names today.**
   - Every sale under $25,000 is unsupported.
   - The records with evidence are strategic landmark sales, bundles or
     business acquisitions.
   - No record has established storage or modelling rights.
2. **Known errors in the public data:**
   - one wrong sale year;
   - one wrong price;
   - one record that matches no reviewed transaction;
   - seven non-domain-only transactions shown as single-domain sales;
   - two undisclosed prices shown as facts.

   None was changed in Sprint 1A. Correcting or retiring them is a Sprint 1B
   decision.
3. **No accuracy claim** is made. The Sprint 0 leave-one-out results remain
   the only accuracy measurement.

## 4. Source and rights limitations

- **Rights:** storage, commercial modelling and redistribution rights are
  `NOT_ESTABLISHED` for all 49 transactions. This blocks any calibration use
  until the owner documents a lawful basis or obtains permission.
- **Document hashes:** they identify what was reviewed. Web pages change, so
  a later fetch may hash differently.
- **Not consulted:** compiled sales databases and court records (PACER).
- **One-reviewer verification:** a second reviewer is required before any
  calibration use.

## 5. Holdout readiness: NOT_READY

- **Readiness gate:** `frozen_permitted: false` while any control is
  NOT_IMPLEMENTED. FROZEN is rejected even with a valid private manifest.
- **Enforced (13 controls):** fail-closed FROZEN validation (no FROZEN status
  is accepted without the private manifest), hash, record count of at least
  150, eligibility, source concentration, and overlap with the registry,
  published seed and comps, repeat sales and normalised name variants.
- **NOT_IMPLEMENTED (7 controls), marked in the status file and the protocol
  §9:** stratum minimums, chronological split, independent naming-class
  labels, evaluation budget, aggregate-only access, the backtest's
  second-level-name check, and Pages-artifact exclusion (separate draft PR).
- **No independent data exists yet.**

## 6. Remediation after independent review (R1–R6)

| Item | Change |
| --- | --- |
| R1 Provenance | Every evidence source must be read directly, with an https URL, access date, locator, quote checked against raw text, review method and document hash. Unchecked automated extraction is rejected. |
| R2 Bundles | A record re-examined from a later amended filing was recorded as a VERIFIED bundle (several domains and a trademark) with `price_scope: BUNDLE_TOTAL`, unallocated and EXCLUDED; its disputed economic value moved to `valuation_caveats`. A website-business acquisition stays recorded as such. |
| R3 Reported evidence | All 23 previously search-only REPORTED/DISPUTED records were re-reviewed from original sources, so none had to be downgraded. Search summaries remain as leads. Precise dates were added where the reviewed sources gave them. |
| R4 Rights | Four separate rights, each with its own basis. Public accessibility cannot grant storage, modelling or redistribution rights. Unknown rights block calibration. |
| R5 Holdout | Fail-closed FROZEN validation. Private manifest checks (outside the repository, hash, count, eligibility, source share, overlap with seed, comps, registry and name variants). Repository-wide manifest detection. A controls map that cannot claim more than the code enforces. |
| R6 Tests | Adversarial cases for every confirmed weakness (see the PR). |

**Corrections caused by direct review:** several records moved between
DISPUTED, REPORTED and VERIFIED once their original sources were read; mixed
cash-and-stock consideration was EXCLUDED; bundles were recorded as bundles;
broker-attested records were labelled as such and kept out of calibration; and
one date conflict that came only from search results was dropped. The
record-level detail is kept privately.

## 7. Decisions needed from the owner

1. **Correcting the published comps (Sprint 1B):** correct or retire the
   records in §3.2, or keep them visible with labels.
2. **Rights:** document a lawful basis, or obtain permission or licences,
   for storage and modelling. Alternatively, keep the dataset citation-only.
3. **Private holdout storage and evaluator access.**
4. **Second reviewer:** who confirms evidence and rights before calibration.
5. **Broker attestations (two records):** both are VERIFIED
   on the broker of record's own release, labelled
   `PARTY_ATTESTATION_ONLY`. Confirm this is acceptable, or require
   independent settlement evidence before VERIFIED.
6. **Website and business acquisitions:** whether they are ever shown
   publicly, even as context.

## 8. Unresolved questions

- Where did the 18 unsupported seed figures come from, and under what terms?
- Record-specific open questions (an unreviewed court order on a bundle's
  price allocation, conflicting dates and prices for an earlier purchase,
  whether a cash-and-stock deal closed, whether two acquirers' filings
  disclose a purchase, and one acquisition year) are kept privately.

## 9. Recommended Sprint 1B scope

1. Owner decisions in §7.
2. A public-data correction PR, with each change backed by the registry.
3. Build a candidate pool of domain-only sales under $100,000 with
   established rights. Split it into calibration data and a frozen private
   holdout, and implement the `NOT_IMPLEMENTED` controls first.
4. Only then, any methodology change, evaluated once against the frozen
   holdout.
