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

## Open items

- A second independent reviewer for the relevance labels.
- An independent holdout drawn from approved exports of the private registry.
