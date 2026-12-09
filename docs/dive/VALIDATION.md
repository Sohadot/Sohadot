# Validation framework

Relevance and price accuracy are validated separately (`js/dive/validation.js`,
runner `scripts/dive/validate.mjs`, report `research/dive/validation-report.v1.json`).

## Design

| Area | Method |
|---|---|
| Temporal holdout | train on sales before a cutoff, test on later sales (`temporalSplit`) |
| Leakage | test sales of a name, or of the same label on another extension, seen in training are removed (`leakageControl`); duplicates and corrections are blocked by the evidence contract |
| Retrieval | labelled query–candidate pairs (A–E): precision of shown comparables, irrelevant-comparable rejection, recall of relevant ones, calibration-pool precision, exact-class agreement, nDCG@5 |
| Price accuracy | log10 error of the geometric centre, median absolute error, signed bias, over/undervaluation beyond 2×, share within 2×, interval coverage, abstention rate, all with sample sizes and a minimum (`priceMetrics`) |
| Segments | by extension, language, category and confidence (`breakdown`) |
| Intervals | residual quantiles measured on independent evidence (`residualQuantiles`) |
| Neutrality | SOHADOT-held names paired with structurally matched independent names must receive identical treatment; no module may read portfolio data; no curated term may match an owned non-dictionary label |

The independent holdout must contain names outside the SOHADOT portfolio and
real, eligible transactions; synthetic data is never evidence of accuracy, and
no expected valuation is set for any SOHADOT-held name.

## Gates in CI

`node scripts/dive/validate.mjs` fails when ownership neutrality fails or when
any irrelevant comparable is shown or not rejected on the labelled set.

## Current results (engine 3.0.0, 9 December 2026)

| Check | Result | Note |
|---|---|---|
| Retrieval, labels v0 (single reviewer), 19 queries, 323 pairs | precision of shown 1.0; irrelevant rejection 1.0; recall 0.733; nDCG@5 0.803; exact-class agreement 0.353 | most disagreements are E-labelled pairs predicted D; neither is shown or used |
| Price accuracy on real data | **not run** | no calibration-eligible transactions; holdout `NOT_READY` |
| Synthetic code-path run | 29/32 answered; interval coverage 0.448; median abs log10 error 0.221 | exercises the code only; says nothing about real accuracy |
| Ownership neutrality | PASS | |

## Activation of financial estimates

`data/dive/calibration.json` stays `INACTIVE` until all of the following exist:
calibration-eligible records in an approved package; a FROZEN independent
holdout; a validation report on that holdout with status ACCEPTED; and numeric
thresholds (`min_comparables_per_estimate`, `min_segment_validation_sample`,
`max_interval_ratio`) set by General Management. The disclosure validator fails
the build if the status changes without them.

## Independent validation process (proposed for approval)

1. **Approved export.** A package of calibration-eligible records is exported
   from the private registry under the evidence contract (revision 1.1
   observation metadata included) and reviewed by two people before release.
2. **Holdout selection.** Someone other than the person tuning the method
   picks a temporal cutoff. Every eligible sale after the cutoff, plus every
   earlier sale of the same names or labels, goes to the holdout. The holdout
   contains names outside the SOHADOT portfolio and is never used to tune.
3. **Freeze.** The method version (`method_version` in `calibration.json`)
   and the holdout's record identifiers and checksum are recorded, and the
   holdout status becomes `FROZEN`. Any later method change needs a new
   holdout or a new cutoff.
4. **Relevance labels.** Two reviewers label the holdout query–candidate
   pairs independently; agreement is reported (Cohen's kappa) and
   disagreements are resolved before scoring.
5. **One evaluation.** `scripts/dive/validate.mjs` runs once on the frozen
   holdout. All results are reported, including failed criteria, abstentions
   and segments below the minimum sample.
6. **Decision.** General Management accepts or rejects the report and, if it
   accepts, sets the thresholds. Only then may `calibration.json` change
   status; the disclosure validator enforces this.
7. **Re-validation.** Required for every new package version that adds
   eligible records, every method change, and at least once a year.

## Proposed thresholds and acceptance criteria (not active)

These are proposals for General Management. They are **not** written into
`calibration.json`, where every threshold remains `null`, and they activate
nothing.

| Threshold | Proposal | Reason |
|---|---|---|
| `min_comparables_per_estimate` | 5, at least 3 of them Class A, from at least 2 independent sources and 2 calendar years | a median of fewer than 5 sales is driven by one or two transactions; the source and year spread guards against one reporter or one market cycle. The code enforces the count today; the class, source and year conditions would be added before activation |
| `min_segment_validation_sample` | 30 holdout sales | below this a segment's error quantiles are too unstable; the segment uses the overall interval and says so (already the code's default minimum in `priceMetrics`) |
| `max_interval_ratio` | 4 (upper bound at most 4× the lower bound) | a wider range carries too little information to state as a price; the result is shown as insufficient evidence instead |

A validation report would be proposed for acceptance only if, on the frozen
holdout:

| Criterion | Proposal |
|---|---|
| Holdout size | at least 100 eligible sales overall |
| Median absolute log10 error | at most 0.30 (within about 2×) |
| Signed bias (median log10 error) | between −0.10 and +0.10 (no systematic over- or undervaluation beyond about 26%) |
| Coverage of the nominal 80% interval | between 0.70 and 0.90 |
| Precision of shown comparables | at least 0.95, with irrelevant-comparable rejection at 1.0 |
| Relevance-label agreement | Cohen's kappa at least 0.6 between the two reviewers |
| Ownership neutrality | PASS |

Segments that miss a criterion stay in the insufficient-evidence state even
if the overall report is accepted.

## Open items

- A second independent reviewer for the relevance labels.
- An independent holdout drawn from approved exports of the private registry.
